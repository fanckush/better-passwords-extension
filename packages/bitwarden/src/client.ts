// Bitwarden's servers, as Better Passwords uses them: signing in (with two-step login and new-device
// codes as steps the caller answers, not errors), refreshing tokens, syncing the encrypted vault and
// saving logins. See docs/bitwarden.md. No browser APIs, and `fetch` is injected, for tests.

import { type Argon2id, type KdfConfig, masterKey, masterPasswordHash } from "./crypto.ts";
import { words } from "./words.ts";

export type Region = "us" | "eu";

/**
 * Where an account lives: a region of Bitwarden's cloud, or a self-hosted server (Bitwarden's own,
 * or Vaultwarden) by the address of its web vault (see `selfHostedUrl`).
 */
export type Server = Region | { url: string };

export interface Servers {
  identity: string;
  api: string;
  vault: string;
}

/** `fetch`, as far as the client uses it. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface Request {
  method?: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  /** A Bearer token to send. */
  token?: string;
  /** The answer has no body. */
  empty?: boolean;
}

export const SERVERS: Record<Region, Servers> = {
  us: {
    identity: "https://identity.bitwarden.com",
    api: "https://api.bitwarden.com",
    vault: "https://vault.bitwarden.com",
  },
  eu: {
    identity: "https://identity.bitwarden.eu",
    api: "https://api.bitwarden.eu",
    vault: "https://vault.bitwarden.eu",
  },
};

/** The addresses of a server: a self-hosted one serves identity and API under its web vault's. */
export function serversFor(server: Server): Servers {
  if (typeof server === "string") return SERVERS[server];
  const base = selfHostedUrl(server.url);
  return { identity: `${base}/identity`, api: `${base}/api`, vault: base };
}

/** Whether `server` is one of Bitwarden's own (cloud) regions. */
export function isCloud(server: Server): server is Region {
  return typeof server === "string";
}

/**
 * A self-hosted server's address as typed, made canonical: https:// when no scheme is given, and
 * without a trailing slash, query or web vault route (`/#/login`). Throws when it isn't one.
 */
export function selfHostedUrl(input: string): string {
  const typed = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    throw new BitwardenError(words("not-a-server-address"), "unsupported");
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || url.username || url.password) {
    throw new BitwardenError(words("not-a-server-address"), "unsupported");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Two-step login methods, by Bitwarden's numbers. Only those we can answer have names. */
export const TwoFactorProvider = { Authenticator: 0, Email: 1, Duo: 2, YubiKey: 3, WebAuthn: 7 } as const;
export type TwoFactorProviderId = number;

export interface ClientOptions {
  server: Server;
  /** A UUID kept per install: Bitwarden lists signed-in devices by it. */
  deviceId: string;
  /** 2 for a Chromium extension, 3 for Firefox's. */
  deviceType: number;
  deviceName: string;
  clientVersion: string;
  fetch?: Fetch;
  argon2?: Argon2id;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  /** When the access token expires, in ms since the epoch. */
  expiresAt: number;
}

/** What a sign-in gives: tokens, and the keys that need the master password to open. */
export interface SignedIn {
  tokens: Tokens;
  kdf: KdfConfig;
  /** The user key, wrapped with the stretched master key (an EncString). */
  protectedUserKey: string;
  /** The RSA private key, wrapped with the user key. */
  protectedPrivateKey?: string;
  /** The master key, derived on the way: kept only long enough to open the user key. */
  masterKey: Uint8Array<ArrayBuffer>;
}

export type SignInResult =
  | { status: "signed-in"; account: SignedIn }
  /** Ask for a code from one of `providers` and sign in again with it. */
  | { status: "two-factor"; providers: TwoFactorProviderId[]; email?: string }
  /** Bitwarden emailed a code to confirm this new device: sign in again with it. */
  | { status: "new-device" };

export interface SignInRequest {
  email: string;
  password: string;
  twoFactor?: { provider: TwoFactorProviderId; code: string; remember?: boolean };
  newDeviceCode?: string;
}

export type BitwardenErrorCode =
  | "wrong-password"
  | "wrong-code"
  | "rate-limited"
  | "unauthorized"
  | "out-of-date"
  | "server"
  | "network"
  | "unsupported";

export class BitwardenError extends Error {
  constructor(
    message: string,
    readonly code: BitwardenErrorCode,
    readonly status?: number,
  ) {
    super(message);
    this.name = "BitwardenError";
  }
}

import type { Fido2CredentialData } from "./passkeys.ts";

/** A cipher as /sync and the cipher endpoints give it: encrypted fields stay EncStrings. */
export interface CipherData {
  id: string;
  type: number;
  organizationId: string | null;
  folderId: string | null;
  favorite: boolean;
  reprompt: number;
  name: string;
  notes: string | null;
  key: string | null;
  revisionDate: string;
  deletedDate: string | null;
  login: {
    username: string | null;
    password: string | null;
    totp: string | null;
    uris: { uri: string | null; match: number | null }[] | null;
    /** Its passkey, if it has one (see passkeys.ts). */
    fido2Credentials?: Fido2CredentialData[] | null;
    [field: string]: unknown;
  } | null;
  /** A card's fields (type 3), each encrypted, or null. */
  card?: {
    cardholderName: string | null;
    brand: string | null;
    number: string | null;
    expMonth: string | null;
    expYear: string | null;
    code: string | null;
  } | null;
  passwordHistory: { password: string; lastUsedDate: string }[] | null;
  [field: string]: unknown;
}

export interface SyncData {
  profile: {
    id: string;
    email: string;
    key: string;
    privateKey: string | null;
    organizations: { id: string; name: string; key: string | null; enabled?: boolean }[];
    [field: string]: unknown;
  };
  ciphers: CipherData[];
  [field: string]: unknown;
}

/** The fields a new or changed login (type 1) or card (type 3) sends, already encrypted. */
export interface CipherRequest {
  type: 1 | 3;
  organizationId: string | null;
  folderId: string | null;
  favorite: boolean;
  reprompt: number;
  name: string;
  notes: string | null;
  key: string | null;
  login?: Record<string, unknown>;
  card?: NonNullable<CipherData["card"]>;
  fields?: unknown;
  passwordHistory?: { password: string; lastUsedDate: string }[] | null;
  lastKnownRevisionDate?: string;
}

export class BitwardenClient {
  readonly #fetch: Fetch;
  readonly #servers: Servers;

  constructor(private readonly options: ClientOptions) {
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#servers = serversFor(options.server);
  }

  get servers() {
    return this.#servers;
  }

  async prelogin(email: string): Promise<KdfConfig> {
    const body = await this.#json<{
      kdf: 0 | 1;
      kdfIterations: number;
      kdfMemory: number | null;
      kdfParallelism: number | null;
    }>(`${this.#servers.identity}/accounts/prelogin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    }).catch((error: unknown) => {
      // a self-hosted address that's something else: a 404, or a web page instead of JSON
      const notFound = !(error instanceof BitwardenError) || (error.code === "server" && error.status === 404);
      if (notFound && !isCloud(this.options.server)) {
        throw new BitwardenError(words("no-server"), "server", 404);
      }
      throw error;
    });
    if (body.kdf !== 0 && body.kdf !== 1) throw new BitwardenError(words("unsupported-key-settings"), "unsupported");
    return {
      kdf: body.kdf,
      iterations: body.kdfIterations,
      ...(body.kdfMemory ? { memory: body.kdfMemory } : {}),
      ...(body.kdfParallelism ? { parallelism: body.kdfParallelism } : {}),
    };
  }

  /**
   * Signs in with the master password. Two-step login and new-device verification come back as
   * steps: call again with the code. The KDF runs on every call (it's what the server checks).
   */
  async signIn(request: SignInRequest, kdf?: KdfConfig): Promise<SignInResult> {
    const config = kdf ?? (await this.prelogin(request.email));
    const key = await masterKey(request.password, request.email, config, this.options.argon2);
    const hash = await masterPasswordHash(key, request.password);
    const form: Record<string, string> = {
      grant_type: "password",
      username: request.email.trim(),
      password: hash,
      scope: "api offline_access",
      client_id: "browser",
      deviceType: String(this.options.deviceType),
      deviceIdentifier: this.options.deviceId,
      deviceName: this.options.deviceName,
    };
    if (request.twoFactor) {
      form.twoFactorToken = request.twoFactor.code.replace(/\s/g, "");
      form.twoFactorProvider = String(request.twoFactor.provider);
      form.twoFactorRemember = request.twoFactor.remember ? "1" : "0";
    }
    if (request.newDeviceCode) form.newDeviceOtp = request.newDeviceCode.trim();

    const response = await this.#send(`${this.#servers.identity}/connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: new URLSearchParams(form),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) return { status: "signed-in", account: signedIn(body, config, key) };
    if (response.status === 429) throw rateLimited();
    if (response.status !== 400) throw serverError(response.status);

    const providers = body.TwoFactorProviders2 as Record<string, { Email?: string } | null> | undefined;
    if (providers && !request.twoFactor) {
      const email = providers[String(TwoFactorProvider.Email)]?.Email;
      return { status: "two-factor", providers: Object.keys(providers).map(Number), ...(email ? { email } : {}) };
    }
    if (isNewDevice(body) && !request.newDeviceCode) return { status: "new-device" };
    // a code was sent, so the password had passed already (it's how the code was asked for)
    if (request.twoFactor || request.newDeviceCode) throw new BitwardenError(words("wrong-code"), "wrong-code", 400);
    if (body.error === "invalid_grant") throw new BitwardenError(words("wrong-password"), "wrong-password", 400);
    throw new BitwardenError(errorMessage(body) ?? words("sign-in-refused"), "server", 400);
  }

  /** Asks Bitwarden to email a two-step login code (when the account uses email codes). */
  async sendEmailCode(email: string, password: string, kdf: KdfConfig): Promise<void> {
    const key = await masterKey(password, email, kdf, this.options.argon2);
    await this.#json(`${this.#servers.api}/two-factor/send-email-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: email.trim(),
        masterPasswordHash: await masterPasswordHash(key, password),
        deviceIdentifier: this.options.deviceId,
      }),
      empty: true,
    });
  }

  async refresh(refreshToken: string): Promise<Tokens> {
    const response = await this.#send(`${this.#servers.identity}/connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "browser", refresh_token: refreshToken }),
    });
    if (response.status === 400 || response.status === 401) {
      throw new BitwardenError(words("signed-out"), "unauthorized", response.status);
    }
    if (response.status === 429) throw rateLimited();
    if (!response.ok) throw serverError(response.status);
    return tokensOf((await response.json()) as Record<string, unknown>, refreshToken);
  }

  sync(accessToken: string): Promise<SyncData> {
    return this.#json(`${this.#servers.api}/sync?excludeDomains=true`, { token: accessToken });
  }

  /**
   * Saves a new item. `userId` is whose key encrypted it (the profile's `id` in /sync): some
   * Vaultwarden versions refuse an item that doesn't say (#103).
   */
  createCipher(accessToken: string, userId: string | undefined, cipher: CipherRequest): Promise<CipherData> {
    return this.#json(`${this.#servers.api}/ciphers`, {
      method: "POST",
      token: accessToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...cipher, encryptedFor: userId }),
    });
  }

  /** As createCipher. Fails with "out-of-date" when someone changed it since `lastKnownRevisionDate`. */
  updateCipher(
    accessToken: string,
    userId: string | undefined,
    id: string,
    cipher: CipherRequest,
  ): Promise<CipherData> {
    return this.#json(`${this.#servers.api}/ciphers/${encodeURIComponent(id)}`, {
      method: "PUT",
      token: accessToken,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...cipher, encryptedFor: userId }),
    });
  }

  async #json<T>(url: string, request: Request = {}): Promise<T> {
    const { token, empty, ...rest } = request;
    const response = await this.#send(url, {
      ...rest,
      headers: { ...rest.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (response.status === 401) throw new BitwardenError(words("sign-in-again"), "unauthorized", 401);
    if (response.status === 429) throw rateLimited();
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const message = errorMessage(body);
      if (response.status === 400 && message && /out of date/i.test(message)) {
        throw new BitwardenError(message, "out-of-date", 400);
      }
      throw new BitwardenError(
        message ?? words("server-status", { status: response.status }),
        "server",
        response.status,
      );
    }
    return (empty ? undefined : await response.json()) as T;
  }

  async #send(url: string, request: Omit<Request, "token" | "empty">): Promise<Response> {
    try {
      return await this.#fetch(url, {
        ...request,
        headers: {
          Accept: "application/json",
          "Bitwarden-Client-Name": "browser",
          "Bitwarden-Client-Version": this.options.clientVersion,
          "Device-Type": String(this.options.deviceType),
          ...request.headers,
        },
      });
    } catch {
      throw new BitwardenError(
        isCloud(this.options.server) ? words("unreachable-cloud") : words("unreachable-server"),
        "network",
      );
    }
  }
}

function signedIn(body: Record<string, unknown>, kdf: KdfConfig, key: Uint8Array<ArrayBuffer>): SignedIn {
  const protectedUserKey = body.Key;
  if (typeof protectedUserKey !== "string") {
    throw new BitwardenError(words("no-master-password"), "unsupported");
  }
  return {
    tokens: tokensOf(body),
    kdf,
    protectedUserKey,
    ...(typeof body.PrivateKey === "string" ? { protectedPrivateKey: body.PrivateKey } : {}),
    masterKey: key,
  };
}

function tokensOf(body: Record<string, unknown>, previousRefresh?: string): Tokens {
  const accessToken = body.access_token;
  const refreshToken = body.refresh_token ?? previousRefresh;
  if (typeof accessToken !== "string" || typeof refreshToken !== "string") {
    throw new BitwardenError(words("no-tokens"), "server");
  }
  const seconds = typeof body.expires_in === "number" ? body.expires_in : 3600;
  return { accessToken, refreshToken, expiresAt: Date.now() + seconds * 1000 };
}

function isNewDevice(body: Record<string, unknown>): boolean {
  const text = `${String(body.error ?? "")} ${String(body.error_description ?? "")} ${errorMessage(body) ?? ""}`;
  return /device_error|new device/i.test(text);
}

/**
 * What an error answer says: Bitwarden's message, with the first field it names when that's all it
 * says ("The model state is invalid."); else ASP.NET's or another server's own wording.
 */
function errorMessage(body: Record<string, unknown>): string | undefined {
  const model = (body.ErrorModel ?? body) as Record<string, unknown>;
  const message =
    model.Message ?? model.message ?? model.title ?? (model.error as { description?: unknown })?.description;
  const errors = (model.ValidationErrors ?? model.validationErrors ?? model.errors) as Record<string, unknown> | null;
  const detail = Object.values(errors ?? {})
    .flat()
    .find((text): text is string => typeof text === "string" && text !== "");
  if (typeof message !== "string") return detail;
  return detail && !message.includes(detail) ? `${message} ${detail}` : message;
}

function rateLimited() {
  return new BitwardenError(words("rate-limited"), "rate-limited", 429);
}

function serverError(status: number) {
  return new BitwardenError(words("server-problem", { status }), "server", status);
}
