#!/usr/bin/env bun
// Runs the fake Strongbox app for end-to-end tests: it listens on a local socket, as the real app
// does in its app group's folder, and answers what the fake afproxy (afproxy.ts) passes on.
//
// Env: FAKE_STRONGBOX_SOCKET  the socket's path
//      FAKE_STRONGBOX_STATE   path to a JSON FakeStrongboxOptions (its databases, how unlocking goes)
//      FAKE_STRONGBOX_LOG     file to append a JSON line to for each request the app takes
//
// Besides afproxy's requests it takes {"control": "finishUnlock", "databaseId"} (the user finishing
// in Strongbox's unlock window late), {"control": "lock", "databaseId"} (Strongbox locking by
// itself) and {"control": "quit"}.

import { appendFileSync, rmSync } from "node:fs";
import { FakeStrongbox, type FakeStrongboxOptions } from "./fake-strongbox.ts";

const socketPath = process.env.FAKE_STRONGBOX_SOCKET;
const statePath = process.env.FAKE_STRONGBOX_STATE;
if (!socketPath || !statePath) throw new Error("FAKE_STRONGBOX_SOCKET and FAKE_STRONGBOX_STATE are needed");
const options: FakeStrongboxOptions = await Bun.file(statePath).json();
const app = new FakeStrongbox(options);
const logPath = process.env.FAKE_STRONGBOX_LOG;

rmSync(socketPath, { force: true });
const server = Bun.listen<{ buffer: string }>({
  unix: socketPath,
  socket: {
    open(socket) {
      socket.data = { buffer: "" };
    },
    data(socket, chunk) {
      socket.data.buffer += new TextDecoder().decode(chunk);
      let request: Record<string, unknown>;
      try {
        request = JSON.parse(socket.data.buffer);
      } catch {
        // more to come: the app reads until what it has parses
        return;
      }
      if (typeof request.control === "string") {
        control(request.control, request.databaseId);
        socket.end("{}");
        return;
      }
      const taken = app.taken.length;
      const answer = app.handle(socket.data.buffer);
      if (logPath) {
        for (const { type, body } of app.taken.slice(taken)) {
          appendFileSync(logPath, `${JSON.stringify({ type, body })}\n`);
        }
      }
      socket.end(answer);
    },
  },
});

function control(what: string, databaseId: unknown) {
  if (what === "quit") {
    server.stop(true);
    rmSync(socketPath as string, { force: true });
    process.exit(0);
  }
  if (typeof databaseId !== "string") return;
  if (what === "finishUnlock") app.finishUnlock(databaseId);
  if (what === "lock") {
    const db = app.databases.find((d) => d.uuid === databaseId);
    if (db) db.locked = true;
  }
}
