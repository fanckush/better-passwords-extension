// The messages Strongbox's Mac app answers for browser AutoFill, as its source defines them
// (macbox/autofill-proxy in github.com/strongbox-password-safe/Strongbox, read 2026-12-11). Names
// and shapes follow its Swift Codable types; docs/strongbox.md says what each one does.
//
// Swift's synthesized Codable needs every key of a request that isn't optional there, even one with
// a default value: those are typed as required here.

/** `AutoFillMessageType`: Swift encodes the enum as its number. */
export const MessageType = {
  status: 0,
  search: 1,
  getCredentialsForUrl: 2,
  copyField: 3,
  lock: 4,
  unlock: 5,
  createEntry: 6,
  getGroups: 7,
  getNewEntryDefaults: 8,
  generatePassword: 9,
  getIcon: 10,
  generatePasswordV2: 11,
  getPasswordStrength: 12,
  getNewEntryDefaultsV2: 13,
  getFavourites: 14,
  copyString: 15,
} as const;

export type MessageType = (typeof MessageType)[keyof typeof MessageType];

/** What afproxy passes to the app: `message` is sealed for the app's key (empty for status). Base64. */
export interface EncryptedRequest {
  clientPublicKey: string;
  nonce: string;
  message: string;
  messageType: MessageType;
}

/**
 * The app's answer: `message` sealed for the request's key, with the app's own (which it keeps
 * until it quits). On failure only `errorMessage` says why, in the clear.
 */
export interface EncryptedResponse {
  success: boolean;
  errorMessage: string;
  serverPublicKey: string;
  message: string;
  nonce: string;
}

/**
 * afproxy's own answer when it couldn't reach the app (it isn't running, or Browser AutoFill is
 * off), or to a launch request: `error` (not `errorMessage`) says why.
 */
export interface ProxyResponse {
  success: boolean;
  error?: string;
}

/** Asks afproxy to open Strongbox (hidden) when it isn't running; the app never sees it. */
export interface LaunchRequest {
  launch: true;
  initiateUnlockDatabaseUuid?: string;
}

export interface DatabaseSummary {
  uuid: string;
  nickName: string;
  autoFillEnabled: boolean;
  includeFavIconForNewEntries: boolean;
  locked: boolean;
}

export interface ServerSettings {
  supportsCreateNew: boolean;
  markdownNotes: boolean;
  colorBlindPalette: boolean;
  colorizePasswords: boolean;
}

export interface StatusResponse {
  serverVersionInfo: string;
  databases: DatabaseSummary[];
  serverSettings?: ServerSettings | null;
}

export interface CustomField {
  key: string;
  value: string;
  concealable: boolean;
}

/** An entry as the app sends it, secrets and all. `totp` is its otpauth:// setup (or empty). */
export interface Credential {
  /** Swift's UUID: uppercase. */
  uuid: string;
  databaseId: string;
  title: string;
  icon: string;
  username: string;
  password: string;
  url: string;
  totp: string;
  customFields: CustomField[];
  attachmentFileNames: string[];
  databaseName: string;
  tags: string[];
  favourite: boolean;
  notes: string;
  modified: string;
}

export interface CredentialsForUrlRequest {
  url: string;
  /** Unset: the app's own setting (Browser AutoFill's strict subdomain matching). */
  subdomainMatching?: boolean;
  skip?: number;
  take?: number;
}

export interface CredentialsForUrlResponse {
  results: Credential[];
  unlockedDatabaseCount: number;
}

/** At most this many per request, whatever `take` says. */
export const MAX_CREDENTIALS_FOR_URL = 24;

export interface SearchRequest {
  query: string;
  skip?: number;
  take?: number;
}

export interface SearchResponse {
  results: Credential[];
}

/** At most this many per request, whatever `take` says. */
export const MAX_SEARCH_RESULTS = 64;

export interface DatabaseRequest {
  databaseId: string;
}

export interface SuccessResponse {
  success: boolean;
}

/** Saved in the database's root group unless `groupId` says otherwise. */
export interface CreateEntryRequest {
  databaseId: string;
  groupId?: string;
  icon?: string;
  title?: string;
  username?: string;
  password?: string;
  url?: string;
}

export interface CreateEntryResponse {
  uuid?: string;
  error?: string;
  credential?: Credential;
}
