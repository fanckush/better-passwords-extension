// Asks Strongbox's Mac app through afproxy, its native-messaging host. afproxy takes one message per
// launch and passes it to the app over a local socket, so each request here is one native message
// (runtime.sendNativeMessage), never a port.
//
// Each request is sealed for the app's key with a new key of ours. The app answers status unsealed
// (it's how its key is learned) and keeps its key until it quits; a request sealed for an older one
// fails to open there, so the key is learned again and the request sent once more.

import { keyPair, nonce, open, seal } from "./box.ts";
import {
  type CreateEntryRequest,
  type CreateEntryResponse,
  type CredentialsForUrlRequest,
  type CredentialsForUrlResponse,
  type EncryptedRequest,
  type EncryptedResponse,
  type LaunchRequest,
  MessageType,
  type SearchRequest,
  type SearchResponse,
  type StatusResponse,
  type SuccessResponse,
} from "./protocol.ts";

/** Sends one native message to afproxy and returns its answer (runtime.sendNativeMessage). */
export type Send = (message: unknown) => Promise<unknown>;

/**
 * Why a request failed. "no-host": this browser can't start afproxy (our manifest isn't there);
 * "host-failed": it started but didn't answer; "not-running": afproxy couldn't reach the app (it
 * isn't open, or its Browser AutoFill is off); "refused": the app said no (`message` says why);
 * "protocol": an answer that isn't what Strongbox sends.
 */
export type StrongboxErrorCode = "no-host" | "host-failed" | "not-running" | "refused" | "protocol";

export class StrongboxError extends Error {
  constructor(
    readonly code: StrongboxErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "StrongboxError";
  }
}

/** What browsers say when the host isn't set up for the extension (Chromium; Firefox). */
const NO_HOST = /native messaging host not found|forbidden|No such native application/i;

/** What the app says when it couldn't open a request: sealed for a key it no longer has. */
const STALE_KEY = /^Can't decode/;

export class StrongboxClient {
  #serverKey: string | undefined;

  constructor(private readonly send: Send) {}

  /** The app's version and its databases (all of them, AutoFill on or not). */
  async status(): Promise<StatusResponse> {
    return this.#request<StatusResponse>(MessageType.status, undefined);
  }

  /** The entries matching `url`, from the unlocked databases with AutoFill on, secrets and all. */
  credentialsForUrl(request: CredentialsForUrlRequest): Promise<CredentialsForUrlResponse> {
    return this.#request(MessageType.getCredentialsForUrl, request);
  }

  /** Entries anywhere in the unlocked databases with AutoFill on, by what the user typed. */
  search(request: SearchRequest): Promise<SearchResponse> {
    return this.#request(MessageType.search, request);
  }

  /** Shows Strongbox's unlock window for the database; true once unlocked, false if not within 10 s. */
  async unlock(databaseId: string): Promise<boolean> {
    return (await this.#request<SuccessResponse>(MessageType.unlock, { databaseId })).success;
  }

  async lock(databaseId: string): Promise<void> {
    await this.#request<SuccessResponse>(MessageType.lock, { databaseId });
  }

  /** A new entry; `error` in the answer when the app couldn't add it. */
  createEntry(request: CreateEntryRequest): Promise<CreateEntryResponse> {
    return this.#request(MessageType.createEntry, request);
  }

  /**
   * Opens Strongbox, hidden, when it isn't running (afproxy does: the app isn't there to ask), with
   * its unlock window for `unlockDatabase` if given. Does nothing while it's running.
   */
  async launch(unlockDatabase?: string): Promise<void> {
    const request: LaunchRequest = {
      launch: true,
      ...(unlockDatabase !== undefined ? { initiateUnlockDatabaseUuid: unlockDatabase } : {}),
    };
    const answer = await this.#send(request);
    if (!isRecord(answer) || answer.success !== true) {
      throw new StrongboxError("not-running", errorOf(answer) ?? "Strongbox couldn't be opened.");
    }
  }

  async #request<T>(type: MessageType, body: object | undefined, retried = false): Promise<T> {
    if (body !== undefined && this.#serverKey === undefined) await this.status();
    const mine = keyPair();
    const request: EncryptedRequest = {
      clientPublicKey: mine.publicKey,
      nonce: nonce(),
      message: "",
      messageType: type,
    };
    if (body !== undefined) {
      // learned just above, or before
      const serverKey = this.#serverKey as string;
      request.message = seal(JSON.stringify(body), request.nonce, serverKey, mine.secretKey);
    }
    const answer = await this.#send(request);
    if (!isEncryptedResponse(answer)) {
      // afproxy's own answer: the app isn't there to ask
      const error = errorOf(answer);
      if (error !== undefined) throw new StrongboxError("not-running", error);
      throw new StrongboxError("protocol", "Strongbox's answer couldn't be read.");
    }
    if (!answer.success) {
      if (body !== undefined && !retried && STALE_KEY.test(answer.errorMessage)) {
        this.#serverKey = undefined;
        return this.#request(type, body, true);
      }
      throw new StrongboxError("refused", answer.errorMessage || "Strongbox refused the request.");
    }
    const text = open(answer.message, answer.nonce, answer.serverPublicKey, mine.secretKey);
    if (text === undefined) throw new StrongboxError("protocol", "Strongbox's answer couldn't be opened.");
    this.#serverKey = answer.serverPublicKey;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new StrongboxError("protocol", "Strongbox's answer couldn't be read.");
    }
  }

  async #send(message: unknown): Promise<unknown> {
    try {
      return await this.send(message);
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      throw new StrongboxError(NO_HOST.test(text) ? "no-host" : "host-failed", text);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isEncryptedResponse(value: unknown): value is EncryptedResponse {
  return (
    isRecord(value) &&
    typeof value.success === "boolean" &&
    typeof value.errorMessage === "string" &&
    typeof value.serverPublicKey === "string" &&
    typeof value.message === "string" &&
    typeof value.nonce === "string"
  );
}

function errorOf(value: unknown): string | undefined {
  return isRecord(value) && typeof value.error === "string" ? value.error : undefined;
}
