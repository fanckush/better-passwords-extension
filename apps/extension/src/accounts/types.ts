import type { OtpSetup } from "@app/otp";
import type { AssertionJSON, RequestOrigin } from "@app/webauthn";
import type { UnlockBy } from "../user-check.ts";

// What the extension needs from a password manager, whichever it is. Each connected account (an
// instance of a provider: Apple Passwords, Bitwarden, maybe two of the same) is one Account. The
// rest of the extension talks to accounts through the registry (registry.ts) and never asks which
// provider one is: adapters handle their provider's quirks.
//
// An account is a core (who it is, its status, how it unlocks) plus what it holds, one part per
// kind of item: logins, verification codes, payment cards, passkeys. Every password manager has logins; the
// other parts are there only on accounts whose provider has them (Apple Passwords keeps no cards).
// A part being there is what says the account has it: there are no flags to keep in step, and
// nothing asks an account for what it doesn't have. A new kind of item is a new optional part
// here, a merged read in the registry, and the pages that offer it; providers add it when they can.

/**
 * Where an account is, in words any provider can use. "needs-setup": this browser can't reach it
 * yet; "unavailable": it can't be used here (for Apple, macOS won't start its helper in this
 * browser); "offline": not connected right now; "unlocking": an unlock is under way (a code is on
 * screen, say).
 */
export type AccountState = "needs-setup" | "unavailable" | "offline" | "locked" | "unlocking" | "unlocked";

/** The `code` of the error when an account couldn't be reached at all, so there's no code to type. */
export const NOT_CONNECTED = "not-connected";

export interface AccountStatus {
  state: AccountState;
  error?: string;
  /** Offline, and connecting for longer than usual: "retry-connection" waits for how it ends. */
  connecting?: true;
  /** Unavailable as an earlier background worker found, not by trying just now. */
  remembered?: true;
}

/** A tab and frame the request is for. Adapters that don't need one ignore it. */
export interface Tab {
  tabId: number;
  frameId?: number;
}

/** For a request from no tab (the popup): a tab id no browser gives out. */
export const NO_TAB: Tab = { tabId: 2 ** 31 - 1 };

/** A saved login, without its password. `id` names it within its account. */
export interface LoginItem {
  id: string;
  username: string;
  /** The sites it's saved for that match the page (hosts or URLs), when the account says. */
  sites?: string[];
}

export interface Credential {
  username: string;
  password: string;
}

/** A verification code the account can give for a site, without its digits. */
export interface OneTimeCodeItem {
  id: string;
  username: string;
  domain: string;
}

/**
 * A saved payment card, without its number or security code: enough to tell cards apart. `id`
 * names it within its account.
 */
export interface CardItem {
  id: string;
  /** What the user named it, if anything ("Travel card"). */
  name: string;
  /** "Visa", "Mastercard"…, as saved or as the number says. */
  brand?: string;
  /** The number's last 4 digits. */
  last4?: string;
  /** When it expires, as saved. */
  expiry?: CardExpiry;
}

export interface CardExpiry {
  /** 1–12. */
  month: number;
  /** Four digits. */
  year: number;
}

/** A card in full, to fill in. A part the user didn't save is empty (or, for the expiry, left out). */
export interface Card {
  holder: string;
  number: string;
  expiry?: CardExpiry;
  /** The security code (CVC). */
  code: string;
}

/**
 * How an account unlocks, as pages see it: they show the matching screen. "pairing-code": the
 * account shows a code elsewhere (Apple's window on the Mac) that is typed in here; "password": a
 * password typed into the extension (Bitwarden's master password); "in-app": the provider's own
 * app unlocks it, in its own window (Strongbox: its password, key file, YubiKey or Touch ID), and
 * nothing is typed here. `touchId` when the companion app can unlock it instead (entering the code,
 * or keeping a key for the password) once macOS checked it's the user, and `by` what macOS will ask
 * for: Touch ID, or the Mac's password; without `by`, it isn't known. `quiet`: it enters the code
 * without asking anything, as the user confirmed it before. `app`: the app's name.
 */
export type UnlockMethod =
  | { kind: "pairing-code"; digits: number; touchId?: boolean; by?: UnlockBy; quiet?: boolean }
  | { kind: "password"; touchId?: boolean; by?: UnlockBy }
  | { kind: "in-app"; app: string };

/** Unlocking with a code shown elsewhere (see UnlockMethod). */
export interface PairingCodeUnlock {
  kind: "pairing-code";
  digits: number;
  /** Shows a code, unless one is on screen or the account is unlocked; `fresh` replaces a shown one. */
  requestCode(fresh: boolean): Promise<void>;
  verifyCode(code: string): Promise<void>;
  /** Whether the companion app can enter the code after Touch ID now. */
  touchIdReady?(): Promise<boolean>;
  /** What macOS would ask for now, once ready. */
  asksFor?(): Promise<UnlockBy | undefined>;
  /** Whether the app would enter it without asking, now. */
  quietly?(): Promise<boolean>;
  /** Unlocks that way after the extension restarted. If it fails, the account is locked, with no code on screen. */
  resume?(): Promise<void>;
  unlockWithTouchId?(): Promise<void>;
}

/** Unlocking with a password typed into the extension. */
export interface PasswordUnlock {
  kind: "password";
  unlock(password: string): Promise<void>;
  /** Checks the password while unlocked, changing nothing: the user is who unlocked (docs/passkeys.md). */
  check(password: string): Promise<void>;
  /** Touch ID instead of the password, through the companion app (Mac only). */
  touchId?: TouchIdUnlock;
}

/**
 * Touch ID for an account that unlocks with a password: once turned on (while unlocked), the
 * companion app keeps a key that opens a copy of the account's own key, kept by the extension. The
 * Mac's password opens it too only if the user chose that (`macPassword`).
 */
export interface TouchIdUnlock {
  /** Whether it's turned on here: the extension keeps the copy. */
  isOn(): boolean;
  /** Whether it's on for the Mac's password too, not Touch ID alone. */
  takesMacPassword(): boolean;
  /** What macOS would ask for now, once ready. */
  asksFor(): Promise<UnlockBy | undefined>;
  /** Whether it's on, and the companion app can unlock with it now. */
  ready(): Promise<boolean>;
  /** Only while unlocked; asks for Touch ID, or with `macPassword` for either. Also to change which. */
  turnOn(macPassword?: boolean): Promise<void>;
  turnOff(): Promise<void>;
  /** Asks for Touch ID. It turns itself off when the key it keeps no longer opens the account. */
  unlock(): Promise<void>;
  /** Asks for Touch ID while unlocked, changing nothing: the user is who unlocked (docs/passkeys.md). */
  check(): Promise<void>;
}

/** Unlocking in the provider's own app (see UnlockMethod). */
export interface AppUnlock {
  kind: "in-app";
  /** The app's name, as the user knows it. */
  app: string;
  /**
   * Shows the app's unlock window (opening the app first if it isn't). The account is "unlocking"
   * until the user is done there, or gives up: its status says which.
   */
  unlock(): Promise<void>;
}

export type Unlock = PairingCodeUnlock | PasswordUnlock | AppUnlock;

/**
 * What an account has, as pages see it (they get data, not the account): worked out from its parts
 * by capabilitiesOf, never set by hand.
 */
export interface Capabilities {
  oneTimeCodes: boolean;
  /** How it takes a new verification code, if it does (see CodeAdding). */
  addCodes?: CodeAdding["kind"];
  cards: boolean;
  passkeys: boolean;
  savePasswords: boolean;
  saveCards: boolean;
  savePasskeys: boolean;
  /** Opening the provider's own app (or web vault), at the site's logins if given. */
  openApp: boolean;
  /** See LoginSaving.asksFirst. */
  asksBeforeSaving: boolean;
  /** How it finds logins for any site (see LoginSearch.matches), if it can. */
  searchLogins?: LoginSearch["matches"];
  /** Whether our lock options apply to it (see Account.locksOnItsOwn). */
  lockOptions: boolean;
  /** Whether it locks after a while unused, as its settings say (see Account.lockIfIdle). */
  lockAfterIdle: boolean;
}

export function capabilitiesOf(account: Account): Capabilities {
  return {
    lockOptions: account.locksOnItsOwn !== true,
    lockAfterIdle: account.lockIfIdle !== undefined,
    oneTimeCodes: account.oneTimeCodes !== undefined,
    ...(account.oneTimeCodes?.adding ? { addCodes: account.oneTimeCodes.adding.kind } : {}),
    cards: account.cards !== undefined,
    passkeys: account.passkeys !== undefined,
    savePasswords: account.logins.saving !== undefined,
    saveCards: account.cards?.saving !== undefined,
    savePasskeys: account.passkeys?.saving !== undefined,
    openApp: account.openApp !== undefined,
    asksBeforeSaving: account.logins.saving?.asksFirst ?? false,
    ...(account.logins.search ? { searchLogins: account.logins.search.matches } : {}),
  };
}

/** Options that differ per account. Each adapter knows which apply to it. */
export interface AccountSettings {
  /** Lock this account when the computer locks or sleeps. */
  lockOnScreenLock: boolean;
  /** Unlock with Touch ID through the companion app, when the account and app allow it. */
  touchId: boolean;
  /** The Mac's password does as well as Touch ID, for an account whose unlock keeps a key (Bitwarden). */
  macPassword?: boolean;
  /** Lock after this many minutes unused, for accounts the extension unlocks; 0: when the browser quits. */
  lockAfterMinutes: number;
  /** Offer its passkeys, and save new ones to it, for accounts that keep passkeys (docs/passkeys.md). */
  passkeys: boolean;
}

/** An account as the extension's pages see it (in Status). */
export interface AccountView extends AccountStatus {
  id: string;
  provider: string;
  label: string;
  detail?: string;
  /** See Account.sites. */
  sites?: string[];
  unlock: UnlockMethod;
  capabilities: Capabilities;
  settings: AccountSettings;
}

/** A login to save for a site. */
export interface LoginToSave {
  hostname: string;
  username: string;
  password: string;
}

/**
 * What saving a login would change: add a new login, or for a saved one (`username` as saved)
 * change its password, or nothing as it has that password already. A provider that can't read a
 * password without asking the user (Apple: Touch ID) says "update": its own prompt skips the rest.
 */
export type SaveChange = { kind: "new" } | { kind: "update" | "unchanged"; username: string };

/**
 * How a save came out, once known. "saved": the account has the login, as `username`; `confirmed`
 * false when that's only assumed, as the provider doesn't report it (Apple, for a changed
 * password). "not-saved": the user said no, or it never showed up.
 */
export type SettledSave = { status: "saved"; username: string; confirmed: boolean } | { status: "not-saved" };

/**
 * How a save came out: settled, or "asking" while the provider asks the user itself, the answer
 * showing only later (Apple: once the login shows up). `settle()` waits for it.
 */
export type SaveOutcome = SettledSave | { status: "asking"; settle(): Promise<SettledSave> };

export interface Account {
  readonly id: string;
  /** Which adapter this is, for storage and display. Never branched on outside the adapter. */
  readonly provider: string;
  /** How the account is named to the user. */
  readonly label: string;
  /** What tells it apart from others of its provider (the email it signs in with). */
  readonly detail?: string | undefined;
  /**
   * The sites the account's own server answers from (match patterns), for those that have one
   * (Bitwarden): without access to them, the browser stops it syncing.
   */
  readonly sites?: string[] | undefined;
  readonly unlock: Unlock;
  readonly status: AccountStatus;
  readonly isUnlocked: boolean;
  onChange(listener: (status: AccountStatus) => void): () => void;

  /** Connects without unlocking. `retry`: the user asked, after the account was unavailable. */
  connect(options?: { retry?: boolean }): Promise<void>;
  /**
   * Brings its status up to date, for an account its provider's app can lock or unlock without
   * telling the extension (Strongbox). Asked before reading what depends on it.
   */
  refresh?(): Promise<void>;
  lock(): void;
  /** It was locked by the user, or with the computer: nothing but the user unlocks it again. */
  stayLocked?(): void;
  /** Forgets the account in this browser (signs out), when it's removed. */
  remove?(): Promise<void>;
  /** Locks if it went unused longer than its settings allow (for accounts the extension unlocks). */
  lockIfIdle?(): Promise<void>;
  /**
   * The provider's own app decides when it locks, in its own settings, so ours don't apply: the
   * extension locks it only when the user says so here, never with the computer, before an update
   * or when it's removed, and its lock options aren't offered.
   */
  readonly locksOnItsOwn?: true;
  /** Opens the provider's app or web vault, for those that have one; `url`: a page, to show its site's logins. */
  openApp?(url?: string): Promise<void>;
  /**
   * Where the user's own login for this account is saved, in another password manager: the site
   * it signs in at (Bitwarden's web vault). Our forms asking for the account's password offer the
   * logins other accounts keep for it (see docs/sign-in-fill.md). None for accounts that don't
   * sign in with a password (Apple's code).
   */
  signInSite?(): Promise<URL | undefined>;

  // What it holds (see the top of this file). Reads need it unlocked unless they say otherwise.
  readonly logins: Logins;
  readonly oneTimeCodes?: OneTimeCodes;
  readonly cards?: Cards;
  readonly passkeys?: Passkeys;
}

/** An account's logins. */
export interface Logins {
  /**
   * The logins saved for the page at `page`. Most providers match its hostname; some (Bitwarden)
   * let a login match only certain paths, so the whole URL is given.
   */
  forPage(page: URL, tab?: Tab): Promise<LoginItem[]>;
  /** One login (no password) by id, if it's still saved for the page. */
  get(page: URL, id: string): Promise<LoginItem | undefined>;
  /** A login's password: the provider may ask the user first (Touch ID). */
  credential(page: URL, id: string, tab: Tab): Promise<Credential | undefined>;
  /** Called when they changed by themselves (a sync brought ones added elsewhere), for accounts that sync. */
  onChanged?(listener: () => void): () => void;
  /** Saving logins, for accounts that can. */
  readonly saving?: LoginSaving;
  /** Finding logins whatever site they're for (the popup's search), for accounts that can. */
  readonly search?: LoginSearch;
}

/**
 * Finding logins whatever site they're saved for, from what the user types (docs/view-all.md).
 * Ids are the same as forPage's, so a login found both ways is one.
 */
export interface LoginSearch {
  /**
   * "text": any part of a login's name, username or sites (the whole vault is readable).
   * "site": only the logins of a site typed in full (Apple's helper lists by exact site only).
   */
  readonly matches: "text" | "site";
  /** For "site", `query` is a hostname (see siteQuery); for "text", what the user typed. */
  find(query: string): Promise<LoginItem[]>;
  /** A found login's password, wherever it's saved: the provider may ask the user first. */
  credential(id: string, tab: Tab): Promise<Credential | undefined>;
}

/** Saving logins to an account. It always goes through offerSave, which decides who asks the user. */
export interface LoginSaving {
  /**
   * The provider asks the user itself before it saves (macOS does, for Apple Passwords), in save().
   * Accounts that don't get our own prompt on the page instead: never both (see offerSave).
   */
  readonly asksFirst: boolean;
  /**
   * False when it can only add logins: a saved one's password can't be changed from here
   * (Strongbox's AutoFill has no way to). The user is then given the new password to change it in
   * the provider's app themselves.
   */
  readonly updates?: false;
  /**
   * False when it can't tell whether a saved login has the same password (Apple's helper only says
   * the login is there): change() says "update" then, and the provider sorts it out in save().
   */
  readonly comparesPasswords?: false;
  /** What saving `login` would change (see SaveChange). */
  change(login: LoginToSave): Promise<SaveChange>;
  /** Saves a login: a new one, or a new password for a saved one. */
  save(login: LoginToSave, tab: Tab): Promise<SaveOutcome>;
}

/** An account's verification codes (it's an authenticator too). */
export interface OneTimeCodes {
  /** The codes it has for a page, without digits. */
  forPage(url: URL, tab?: Tab): Promise<OneTimeCodeItem[]>;
  /** A code's digits, current now: the provider may ask the user first. */
  code(url: URL, id: string, tab: Tab): Promise<string | undefined>;
  /** Called when it has a new code (one that just arrived by SMS, say), or they changed in a sync. */
  onChanged(listener: () => void): () => void;
  /** Adding a site's authenticator setup, for accounts that can (docs/adding-codes.md). */
  readonly adding?: CodeAdding;
}

/**
 * Adding a site's authenticator setup to an account. "direct": the extension picks the login with
 * the user and saves it, knowing how that went. "in-app": the provider's own app takes it, the user
 * picks the login there, and nothing says whether they did.
 */
export type CodeAdding = DirectCodeAdding | InAppCodeAdding;

export interface DirectCodeAdding {
  readonly kind: "direct";
  /** The logins saved for the page, with whether they have a code already: `setup`'s, or another. */
  logins(page: URL, setup: OtpSetup): Promise<CodeLogin[]>;
  /**
   * Saves `uri` (otpauth://totp/…) in the login `id`, or without one in a new login. A login that
   * has another code keeps it, and this fails, unless the user agreed to `replace` it.
   */
  add(page: URL, code: { uri: string; id?: string; username: string; replace: boolean }): Promise<void>;
}

/** A login as adding a code to it sees it. */
export interface CodeLogin extends LoginItem {
  code: "none" | "same" | "other";
  /** It asks for the master password again: only the provider's own app changes it. */
  reprompt?: true;
}

export interface InAppCodeAdding {
  readonly kind: "in-app";
  /** Whether its app takes one here. Answered while locked too. */
  available(): Promise<boolean>;
  /**
   * Opens the app to add `uri`. Works while locked. The app suggests the logins of the site the
   * link's issuer names (see withIssuer).
   */
  open(uri: string, hostname: string): Promise<void>;
  /** Codes added this way are listed only once the account was locked and unlocked again. */
  readonly listedAfterUnlock?: true;
}

/** An account's payment cards. Unlike logins they belong to no site: any page's card form may take one. */
export interface Cards {
  /** The cards saved, without their numbers or codes. */
  list(): Promise<CardItem[]>;
  /** A card in full, to fill in: the provider may ask the user first. */
  get(id: string, tab: Tab): Promise<Card | undefined>;
  /**
   * Whether any card is saved, answered while locked too, so a card form offers unlocking only for
   * an account with cards. One that can't tell before unlocking says true.
   */
  anySaved(): Promise<boolean>;
  /** Called when they changed by themselves (a sync), for accounts that sync. */
  onChanged?(listener: () => void): () => void;
  /** Saving cards, for accounts that can. */
  readonly saving?: CardSaving;
}

/**
 * What saving a card would change. A card is known by its number: one saved already is updated
 * (a renewed card's new expiry, say), keeping what the form didn't ask for; `name` is how it's
 * saved, `changes` what differs (never a number or code itself). "unchanged": it's saved as is.
 */
export type CardChange =
  | { kind: "new" }
  | { kind: "update"; name: string; changes: CardFieldChange[] }
  | { kind: "unchanged"; name: string };

/**
 * A part of a saved card that saving changes. The name and expiry are shown (the menu shows the
 * expiry anyway); the code never is.
 */
export type CardFieldChange =
  | { part: "holder"; from?: string; to: string }
  | { part: "code" }
  | { part: "expiry"; from?: CardExpiry; to: CardExpiry };

/** Saving cards to an account: always after asking the user (no provider asks for cards itself). */
export interface CardSaving {
  change(card: Card): Promise<CardChange>;
  save(card: Card): Promise<void>;
}

/**
 * A saved passkey, without its key: enough to offer it, and to tell whether it's one a site names.
 * `id` names it within its account.
 */
export interface PasskeyItem {
  id: string;
  /** The ID sites know it by, base64url. */
  credentialId: string;
  /** Who it signs in as, as the site named them when it was saved. */
  username: string;
  /** Offered without the site naming it (a "resident key"). */
  discoverable: boolean;
  /** Its item has no password: listed as a login too (`id` its ref), it fills only a username. */
  passwordless?: true;
}

/**
 * A sign-in to answer: built by the background from where the request came from, never by the
 * page (see docs/passkeys.md, Security). The provider signs it with the passkey's key.
 */
export interface PasskeySignIn {
  rpId: string;
  challenge: string;
  from: RequestOrigin;
  /** The user confirmed it's them just now (Touch ID, the master password), not only clicked. */
  userVerified: boolean;
}

/** A new passkey to keep: its key and ID made by the background, the rest from the site's request. */
export interface NewPasskey {
  /** The site's address: a new login is saved for it. */
  origin: string;
  rpId: string;
  /** How the site names itself ("Example"). */
  rpName: string;
  /** The site's ID for the user, base64url. */
  userHandle: string;
  userName: string;
  userDisplayName: string;
  /** 16 random bytes (a UUID), base64url. */
  credentialId: string;
  /** PKCS #8, base64url. */
  privateKey: string;
}

/** An account's passkeys. Like cards, a part only some providers have (Apple's helper gives none out). */
export interface Passkeys {
  /** Who makes its passkeys, as sites are told (an AAGUID): sites show it as where a passkey is kept. */
  readonly aaguid: string;
  /** The passkeys saved for a site (its relying party ID, matched exactly). */
  forSite(rpId: string): Promise<PasskeyItem[]>;
  /**
   * Whether any passkey is saved, answered while locked too, so a passkey request offers unlocking
   * only for an account that has some. One that can't tell before unlocking says true.
   */
  anySaved(): Promise<boolean>;
  /** Signs in with passkey `id`: the key never leaves the provider, which also keeps its counter. */
  signIn(id: string, request: PasskeySignIn): Promise<AssertionJSON>;
  /** Called when they changed by themselves (a sync), for accounts that sync. */
  onChanged?(listener: () => void): () => void;
  /** Saving new passkeys, for accounts that can. */
  readonly saving?: PasskeySaving;
}

/** Saving new passkeys to an account: always after asking the user, on the page (no provider asks itself). */
export interface PasskeySaving {
  /** Which of the IDs a site already has (it lists them so the user doesn't save a second one) are saved here. */
  saved(credentialIds: readonly string[]): Promise<boolean>;
  /**
   * Saves it: to the site's login with that username when it has no passkey yet, else as a new
   * login (a login holds one passkey, and replacing one could lock the user out of the site).
   */
  save(passkey: NewPasskey): Promise<void>;
}
