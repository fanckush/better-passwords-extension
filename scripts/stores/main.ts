// The store workflow's steps (.github/workflows/stores.yml). Files live in $STATUS_DIR (./status):
//   previous.json        what the badges branch remembered last time: { chrome: Memory, firefox: Memory }
//   <store>.json         the store's README badge (a shields.io endpoint)
//   <store>.memory.json  what this run remembers about the store
//
//   check <store>                  read the store, write its badge and memory, set the step's `action`
//   failed <store> <version> <log> remember a failed submission and explain it
//   collect <dir>                  gather badges and memory for the badges branch into <dir>

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  badge,
  chromeState,
  compare,
  diagnose,
  firefoxState,
  latestRelease,
  type Memory,
  plan,
  STORES,
  type Store,
} from "./stores.ts";

const env = process.env;
const dir = env.STATUS_DIR ?? "status";
const LABEL: Record<Store, string> = { chrome: "Chrome Web Store", firefox: "Firefox Add-ons" };

const read = <T>(path: string, fallback: T): T =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
const write = (name: string, value: unknown) => writeFileSync(join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
const output = (values: Record<string, string>) => {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v.replaceAll("\n", " ")}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, lines.join(""));
};
const summary = (markdown: string) => {
  console.log(markdown);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
};

function memoryOf(store: Store): Memory {
  return (
    read<Memory | undefined>(join(dir, `${store}.memory.json`), undefined) ??
    read<Record<string, Memory>>(join(dir, "previous.json"), {})[store] ??
    {}
  );
}

function asStore(name: string | undefined): Store {
  if (!STORES.includes(name as Store))
    throw new Error(`unknown store ${JSON.stringify(name)}; use ${STORES.join(" or ")}`);
  return name as Store;
}

async function check(store: Store) {
  const repo = env.GITHUB_REPOSITORY ?? "fanckush/better-passwords-extension";
  const [latest, state] = await Promise.all([
    latestRelease(repo, env.GITHUB_TOKEN),
    store === "chrome" ? chromeState(env) : firefoxState(env),
  ]);
  let memory = memoryOf(store);
  // the store has it: forget the failure
  if (latest && ((state.live && compare(state.live, latest) >= 0) || state.review?.version === latest)) memory = {};
  const { action, why } = latest
    ? plan(store, state, latest, memory, {
        scheduled: env.GITHUB_EVENT_NAME === "schedule",
        replacePending: env.REPLACE_PENDING === "true",
      })
    : { action: "none" as const, why: "there's no extension release yet" };

  mkdirSync(dir, { recursive: true });
  const shown = badge(store, state, latest, memory);
  write(`${store}.json`, shown);
  write(`${store}.memory.json`, memory);
  output({ action, version: latest ?? "", why });
  summary(`**${LABEL[store]}:** ${shown.message}. ${action === "submit" ? "Submitting" : "Nothing to send"}: ${why}.`);
}

function failed(store: Store, version: string, log: string) {
  const hint = diagnose(store, existsSync(log) ? readFileSync(log, "utf8") : "");
  mkdirSync(dir, { recursive: true });
  write(`${store}.memory.json`, { failed: version, ...(hint && { hint }) } satisfies Memory);
  console.log(`::error title=${LABEL[store]} didn't take v${version}::${hint ?? "See the submit step's log."}`);
  summary(`**${LABEL[store]}** didn't take v${version}. ${hint ?? "See the submit step's log."}`);
}

function collect(out: string) {
  mkdirSync(out, { recursive: true });
  const status = read<Record<string, Memory>>(join(dir, "previous.json"), {});
  for (const store of STORES) {
    // a store whose job died before it wrote anything keeps last time's badge and memory
    const memory = join(dir, `${store}.memory.json`);
    if (existsSync(memory)) status[store] = read(memory, {});
    if (existsSync(join(dir, `${store}.json`))) copyFileSync(join(dir, `${store}.json`), join(out, `${store}.json`));
  }
  writeFileSync(join(out, "status.json"), `${JSON.stringify(status, null, 2)}\n`);
}

const [command, ...args] = process.argv.slice(2);
if (command === "check") await check(asStore(args[0]));
else if (command === "failed" && args[1] && args[2]) failed(asStore(args[0]), args[1], args[2]);
else if (command === "collect" && args[0]) collect(args[0]);
else throw new Error("usage: main.ts check <store> | failed <store> <version> <log> | collect <dir>");
