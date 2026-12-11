#!/usr/bin/env bun
// The fake afproxy, for end-to-end tests: like Strongbox's (AutoFillProxyClient.m), it reads one
// native message, passes it to the app over its socket, writes the app's answer back and quits.
// When the app isn't there it answers itself, and a launch request starts the fake app
// (app-main.ts) with the same environment.
//
// Env: FAKE_STRONGBOX_SOCKET  the fake app's socket (see app-main.ts for the rest)
//      FAKE_STRONGBOX_LAUNCH  a file to append a line to instead of starting the app: whoever
//                             watches it opens the app, as Launch Services does for the real one
//                             (a child of ours would keep the browser's pipes open)

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { encodeFrame, readFrame } from "./native-messaging.ts";

const socketPath = process.env.FAKE_STRONGBOX_SOCKET;

const message = await readFrame(Bun.stdin.stream());
if (message === undefined) process.exit(0);

let answer: unknown;
const reply = socketPath ? await ask(socketPath, JSON.stringify(message)) : undefined;
if (reply !== undefined) {
  answer = /🔴|✅|⚠️/u.test(reply)
    ? { success: false, error: "🔴 Response contains an emoji which will crash Chrome! Not sending." }
    : JSON.parse(reply);
} else if (typeof message === "object" && message !== null && "launch" in message) {
  const log = process.env.FAKE_STRONGBOX_LOG;
  if (log) appendFileSync(log, `${JSON.stringify({ type: "launch", body: message })}\n`);
  const launchFile = process.env.FAKE_STRONGBOX_LAUNCH;
  if (launchFile) appendFileSync(launchFile, "launch\n");
  else launchApp();
  // the real afproxy waits for Launch Services, not for the app to listen
  answer = { success: true };
} else {
  answer = { success: false, error: "connect failed! [Connection refused]" };
}
await Bun.write(Bun.stdout, encodeFrame(answer));
process.exit(0);

function launchApp() {
  const app = spawn(process.execPath, [resolve(import.meta.dirname, "app-main.ts")], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  app.unref();
}

/** The app's whole answer, or undefined when it isn't listening. */
async function ask(path: string, request: string): Promise<string | undefined> {
  const { promise, resolve: done } = Promise.withResolvers<string | undefined>();
  let received = "";
  try {
    await Bun.connect({
      unix: path,
      socket: {
        open(socket) {
          socket.write(request);
        },
        data(_socket, chunk) {
          received += new TextDecoder().decode(chunk);
        },
        close() {
          done(received);
        },
        error() {
          done(undefined);
        },
        connectError() {
          done(undefined);
        },
      },
    });
  } catch {
    return undefined;
  }
  return promise;
}
