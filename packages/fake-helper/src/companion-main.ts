#!/usr/bin/env bun
// Runs a stand-in for the Touch ID companion's native host (apps/companion), for end-to-end tests.
// It answers like the real host after the user confirmed (or cancelled) Touch ID.
//
// Env: FAKE_COMPANION_CODE    the code to "read" (the fake helper's fixed code)
//      FAKE_COMPANION_RESULT  "ok" (default), "cancelled" or "needs-accessibility"
//      FAKE_COMPANION_EMAILS  comma-separated emails on the "Me" card, or "needs-contacts"
//      FAKE_COMPANION_UPDATE  a newer app version to report as out
//      FAKE_COMPANION_KEYS    a JSON file keeping unlock keys between runs (each message starts the host)
//      FAKE_COMPANION_STRONGBOX  what linking Strongbox finds: "linked", "not-installed" (default) or
//                                "autofill-off"
//      FAKE_COMPANION_STRONGBOX_MANIFEST  where linking writes our manifest for Strongbox's host
//                                         (the browser's NativeMessagingHosts folder), and
//      FAKE_COMPANION_STRONGBOX_HOST      the (fake) afproxy it points at

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { encodeFrame, FrameDecoder } from "./native-messaging.ts";

const result = process.env.FAKE_COMPANION_RESULT ?? "ok";
const decoder = new FrameDecoder();

const keysFile = process.env.FAKE_COMPANION_KEYS;

function keys(): Record<string, string> {
  return keysFile && existsSync(keysFile) ? JSON.parse(readFileSync(keysFile, "utf8")) : {};
}

function saveKeys(value: Record<string, string>) {
  if (keysFile) writeFileSync(keysFile, JSON.stringify(value));
}

/** Touch ID dismissed, as the real host says it. */
const cancelled = { ok: false, version: 6, error: "cancelled", message: "Touch ID was cancelled." };

function reply(message: { type?: string; account?: string; key?: string }) {
  if (message.type === "hello") {
    const update = process.env.FAKE_COMPANION_UPDATE || undefined;
    return {
      ok: true,
      version: 6,
      app: "1.0.0",
      update,
      accessibility: result !== "needs-accessibility",
      biometrics: true,
      browserSupported: true,
    };
  }
  if (message.type === "keep-unlock-key" && message.account && message.key) {
    if (result === "cancelled") return cancelled;
    saveKeys({ ...keys(), [message.account]: message.key });
    return { ok: true, version: 6 };
  }
  if (message.type === "unlock-key" && message.account) {
    const key = keys()[message.account];
    if (!key) return { ok: false, version: 6, error: "no-unlock-key", message: "Touch ID unlock is off." };
    return result === "cancelled" ? cancelled : { ok: true, version: 6, key };
  }
  if (message.type === "forget-unlock-key" && message.account) {
    const { [message.account]: _, ...rest } = keys();
    saveKeys(rest);
    return { ok: true, version: 6 };
  }
  if (message.type === "link-strongbox") {
    const state = process.env.FAKE_COMPANION_STRONGBOX ?? "not-installed";
    const manifest = process.env.FAKE_COMPANION_STRONGBOX_MANIFEST;
    const host = process.env.FAKE_COMPANION_STRONGBOX_HOST;
    if (state === "linked" && manifest && host) {
      writeFileSync(
        manifest,
        JSON.stringify({
          name: basename(manifest, ".json"),
          description: "test double for e2e tests",
          path: host,
          type: "stdio",
          allowed_origins: [`chrome-extension://${process.env.FAKE_COMPANION_EXTENSION_ID ?? ""}/`],
        }),
      );
    }
    return { ok: true, version: 7, strongbox: state };
  }
  if (message.type === "my-emails") {
    const emails = process.env.FAKE_COMPANION_EMAILS ?? "";
    if (emails === "needs-contacts") {
      return { ok: false, version: 2, error: "needs-contacts", message: "Allow Contacts in Better Passwords." };
    }
    return { ok: true, version: 2, emails: emails ? emails.split(",") : [] };
  }
  if (message.type !== "read-code") return { ok: false, version: 1, message: "unknown request" };
  if (result === "ok") return { ok: true, version: 1, code: process.env.FAKE_COMPANION_CODE ?? "123456" };
  const messages: Record<string, string> = {
    cancelled: "Touch ID was cancelled.",
    "needs-accessibility": "Open Better Passwords and allow Accessibility.",
  };
  return { ok: false, version: 1, error: result, message: messages[result] ?? result };
}

const reader = Bun.stdin.stream().getReader();
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  for (const message of decoder.push(value)) {
    await Bun.write(Bun.stdout, encodeFrame(reply(message as { type?: string })));
  }
}
