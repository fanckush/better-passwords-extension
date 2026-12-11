// The page script (entrypoints/passkeys-page.content.ts): in the page's own world, it replaces
// navigator.credentials.get and .create before the page's scripts run, keeping the browser's own
// (docs/passkeys.md). A passkey request goes to our content script as JSON; what comes back is a
// credential (built here into the objects the browser would give), a hand-off to the browser's own
// function, or an error. Anything that isn't a passkey request, or that we can't read, goes to the
// browser untouched.
//
// It holds no secrets and decides nothing: the page can see it, call it and break it, and still
// gets nothing it couldn't get from the browser (see Security in docs/passkeys.md).

import type { AssertionJSON, CreationOptionsJSON, RegistrationJSON, RequestOptionsJSON } from "@app/webauthn";
// only the bytes helpers: the page script stays small (no public suffix list in every page)
import { fromBase64Url, toBase64Url } from "@app/webauthn/bytes";
import { PASSKEY_CHANNEL, type PasskeyReply } from "./types.ts";

/** How long a request waits for the user when the site sets no timeout: as long as Chrome's prompt waits. */
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
/** The range a site's own timeout is kept in. */
const MIN_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 10 * 60_000;

type Get = CredentialsContainer["get"];
type Create = CredentialsContainer["create"];

function bytes(source: BufferSource): Uint8Array {
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  throw new TypeError("not a buffer");
}

const b64 = (source: BufferSource) => toBase64Url(bytes(source));

function descriptors(list: readonly PublicKeyCredentialDescriptor[] | undefined) {
  return list?.map(({ id, type, transports }) => ({
    id: b64(id),
    type,
    ...(transports ? { transports: [...transports] } : {}),
  }));
}

/** A sign-in's options as JSON. Throws on options it can't read (they go to the browser as they are). */
export function requestJSON(options: PublicKeyCredentialRequestOptions): RequestOptionsJSON {
  const allow = descriptors(options.allowCredentials);
  return {
    challenge: b64(options.challenge),
    ...(options.rpId !== undefined ? { rpId: options.rpId } : {}),
    ...(allow ? { allowCredentials: allow } : {}),
    ...(options.userVerification !== undefined ? { userVerification: options.userVerification } : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
  };
}

/** A new passkey's options as JSON. Throws on options it can't read. */
export function creationJSON(options: PublicKeyCredentialCreationOptions): CreationOptionsJSON {
  const exclude = descriptors(options.excludeCredentials);
  const selection = options.authenticatorSelection;
  return {
    rp: { name: options.rp.name, ...(options.rp.id !== undefined ? { id: options.rp.id } : {}) },
    user: { id: b64(options.user.id), name: options.user.name, displayName: options.user.displayName },
    challenge: b64(options.challenge),
    pubKeyCredParams: options.pubKeyCredParams.map(({ type, alg }) => ({ type, alg })),
    ...(exclude ? { excludeCredentials: exclude } : {}),
    ...(selection
      ? {
          authenticatorSelection: {
            ...(selection.authenticatorAttachment !== undefined
              ? { authenticatorAttachment: selection.authenticatorAttachment }
              : {}),
            ...(selection.residentKey !== undefined ? { residentKey: selection.residentKey } : {}),
            ...(selection.requireResidentKey !== undefined ? { requireResidentKey: selection.requireResidentKey } : {}),
            ...(selection.userVerification !== undefined ? { userVerification: selection.userVerification } : {}),
          },
        }
      : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.extensions?.credProps ? { extensions: { credProps: true } } : {}),
  };
}

const buffer = (text: string): ArrayBuffer => fromBase64Url(text).buffer;

/** Own properties that shadow the prototype's getters, which only work on the browser's own objects. */
function define<T extends object>(prototype: object, values: Record<string, unknown>): T {
  const object = Object.create(prototype) as T;
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(object, name, { value, enumerable: true, configurable: true });
  }
  return object;
}

/**
 * The credential the browser would give for `json`: a PublicKeyCredential (instanceof and all),
 * with its response, getClientExtensionResults() and toJSON().
 */
export function credentialFrom(json: AssertionJSON | RegistrationJSON, realm: typeof globalThis = globalThis) {
  const r = json.response;
  const response =
    "attestationObject" in r
      ? define<AuthenticatorAttestationResponse>(realm.AuthenticatorAttestationResponse.prototype, {
          clientDataJSON: buffer(r.clientDataJSON),
          attestationObject: buffer(r.attestationObject),
          getTransports: () => [...r.transports],
          getAuthenticatorData: () => buffer(r.authenticatorData),
          getPublicKey: () => buffer(r.publicKey),
          getPublicKeyAlgorithm: () => r.publicKeyAlgorithm,
        })
      : define<AuthenticatorAssertionResponse>(realm.AuthenticatorAssertionResponse.prototype, {
          clientDataJSON: buffer(r.clientDataJSON),
          authenticatorData: buffer(r.authenticatorData),
          signature: buffer(r.signature),
          userHandle: r.userHandle !== undefined ? buffer(r.userHandle) : null,
        });
  return define<PublicKeyCredential>(realm.PublicKeyCredential.prototype, {
    id: json.id,
    rawId: buffer(json.rawId),
    type: json.type,
    authenticatorAttachment: json.authenticatorAttachment,
    response,
    getClientExtensionResults: () => structuredClone(json.clientExtensionResults),
    toJSON: () => structuredClone(json),
  });
}

/** The error the browser would throw for a reply's error. */
function domError(reply: Extract<PasskeyReply, { kind: "error" }>): DOMException {
  return new DOMException(reply.message, reply.name);
}

const aborted = (signal: AbortSignal) =>
  signal.reason ?? new DOMException("signal is aborted without reason", "AbortError");

function timeoutOf(ms: number | undefined): number {
  if (ms === undefined || !Number.isFinite(ms)) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(ms, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

/** Talks to our content script through the window: requests out, replies in. */
export interface Channel {
  /** Asks; resolves with the reply, however long the user takes. */
  ask(kind: "get" | "create", conditional: boolean, options: unknown): { id: string; reply: Promise<PasskeyReply> };
  /** Tells that request `id` ended here (the page gave up, or the browser answered it). */
  done(id: string): void;
}

export function windowChannel(win: Window = window): Channel {
  const waiting = new Map<string, (reply: PasskeyReply) => void>();
  win.addEventListener("message", (event) => {
    const data = event.data as { channel?: unknown; to?: unknown; id?: unknown; reply?: PasskeyReply } | undefined;
    if (event.source !== win || data?.channel !== PASSKEY_CHANNEL || data.to !== "page") return;
    if (typeof data.id !== "string" || !data.reply) return;
    const resolve = waiting.get(data.id);
    waiting.delete(data.id);
    resolve?.(data.reply);
  });
  const post = (message: Record<string, unknown>) =>
    win.postMessage({ channel: PASSKEY_CHANNEL, to: "extension", ...message }, win.location.origin);
  return {
    ask(kind, conditional, options) {
      const id = crypto.randomUUID();
      const reply = new Promise<PasskeyReply>((resolve) => waiting.set(id, resolve));
      post({ type: "request", id, kind, conditional, options });
      return { id, reply };
    },
    done(id) {
      if (!waiting.delete(id)) return;
      post({ type: "done", id });
    },
  };
}

/**
 * The replacements for navigator.credentials' get and create, around the browser's own, which
 * take every request that isn't ours to answer.
 */
export function passkeyFunctions(
  native: { get: Get; create: Create },
  channel: Channel,
  realm: typeof globalThis = globalThis,
) {
  /** Waits for our reply, the page giving up, or the time running out. */
  function ask(
    kind: "get" | "create",
    options: unknown,
    signal: AbortSignal | null | undefined,
    timeout: number | undefined,
  ): Promise<PasskeyReply> {
    const { id, reply } = channel.ask(kind, false, options);
    return new Promise<PasskeyReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        channel.done(id);
        reject(new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"));
      }, timeoutOf(timeout));
      const onAbort = () => {
        clearTimeout(timer);
        channel.done(id);
        reject(aborted(signal as AbortSignal));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      void reply.then((answer) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(answer);
      });
    });
  }

  function settle(reply: PasskeyReply, browser: () => Promise<Credential | null>) {
    if (reply.kind === "credential") return credentialFrom(reply.credential, realm);
    if (reply.kind === "handoff") return browser();
    throw domError(reply);
  }

  /** The passkey list on a username field: the browser's, and ours in the inline menu, whichever answers first. */
  function conditional(options: CredentialRequestOptions, json: RequestOptionsJSON): Promise<Credential | null> {
    const ours = new AbortController();
    const signals = [ours.signal, ...(options.signal ? [options.signal] : [])];
    const browser = native.get({ ...options, signal: AbortSignal.any(signals) });
    const { id, reply } = channel.ask("get", true, json);
    return new Promise((resolve, reject) => {
      let settled = false;
      browser.then(
        (credential) => {
          if (settled) return;
          settled = true;
          channel.done(id);
          resolve(credential);
        },
        (error: unknown) => {
          // aborted by us, as ours answered
          if (settled) return;
          settled = true;
          channel.done(id);
          reject(error);
        },
      );
      void reply.then((answer) => {
        if (settled || answer.kind !== "credential") return;
        settled = true;
        ours.abort();
        resolve(credentialFrom(answer.credential, realm));
      });
    });
  }

  async function get(options?: CredentialRequestOptions): Promise<Credential | null> {
    const publicKey = options?.publicKey;
    const mediation = options?.mediation as string | undefined;
    if (!publicKey || mediation === "silent" || mediation === "immediate") return native.get(options);
    if (options.signal?.aborted) throw aborted(options.signal);
    let json: RequestOptionsJSON;
    try {
      json = requestJSON(publicKey);
    } catch {
      return native.get(options);
    }
    if (mediation === "conditional") return conditional(options, json);
    const reply = await ask("get", json, options.signal, publicKey.timeout);
    return settle(reply, () => native.get(options));
  }

  async function create(options?: CredentialCreationOptions): Promise<Credential | null> {
    const publicKey = options?.publicKey;
    if (!publicKey) return native.create(options);
    if (options.signal?.aborted) throw aborted(options.signal);
    let json: CreationOptionsJSON;
    try {
      json = creationJSON(publicKey);
    } catch {
      return native.create(options);
    }
    const reply = await ask("create", json, options.signal, publicKey.timeout);
    return settle(reply, () => native.create(options));
  }

  return { get, create };
}

/** Puts our get and create on the page's navigator.credentials, once. */
export function installPasskeys(win: Window & typeof globalThis = window): void {
  const container = win.navigator.credentials as CredentialsContainer | undefined;
  if (!container || typeof win.PublicKeyCredential !== "function") return;
  const native = { get: container.get.bind(container), create: container.create.bind(container) };
  const { get, create } = passkeyFunctions(native, windowChannel(win), win);
  for (const [name, value] of [
    ["get", get],
    ["create", create],
  ] as const) {
    Object.defineProperty(container, name, { value, configurable: true, writable: true, enumerable: true });
  }
}
