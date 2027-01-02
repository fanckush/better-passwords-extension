// Reads Apple's pairing code on Windows after Windows Hello, where there's no companion app: an optional
// script the user adds with the setup (scripts/windows-code-reader.ps1). Without it, or when it can't
// tell the code, the user types it as ever.

import { CODE_READER_HOST } from "./config.ts";

type SendNative = (host: string, message: unknown) => Promise<unknown>;

/**
 * The code on screen; or `asked`, whether Windows Hello was asked for before it failed (its prompt
 * closes the popup); or nothing where the reader wasn't added.
 */
export type ShownCode = { code: string } | { asked: boolean } | undefined;

/** The reader's failures that come after Windows Hello's prompt. */
const AFTER_HELLO = ["not-confirmed", "no-code"];

/**
 * Asks for Windows Hello, saying `reason`, then reads the code. Never throws: why it failed goes to the
 * console, never a code.
 */
export async function readWindowsCode(
  reason: string,
  sendNative: SendNative = (host, message) => browser.runtime.sendNativeMessage(host, message as object),
): Promise<ShownCode> {
  let reply: { ok?: unknown; code?: unknown; error?: unknown; message?: unknown } | undefined;
  try {
    reply = (await sendNative(CODE_READER_HOST, { type: "read-code", reason })) as typeof reply;
  } catch {
    // not added: most people
    return undefined;
  }
  if (reply?.ok === true && typeof reply.code === "string" && /^\d{6}$/.test(reply.code)) return { code: reply.code };
  // the reader's words never hold a code
  const { error, message } = reply ?? {};
  const why = [error, message].filter((part) => typeof part === "string").join(": ");
  console.warn("couldn't read Apple's code:", why || "no answer");
  return { asked: AFTER_HELLO.includes(error as string) };
}
