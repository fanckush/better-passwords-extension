// Reports of pages the extension gets wrong, from your side (docs/reports.md):
//
//   bun run report                what's ready to review, or waits for you
//   bun run report <number>       brings that site's fix into the project, staged; with no fix, shows the report
//   bun run report <number> fixed you fixed that site: the next version tells its reporters, and the issue closes
//   bun run report fixed          the same for the reports the daily run closed as fixed by an earlier change
//   bun run report daily          the daily run, now: up to 3 sites, with Claude
//   bun run report daily on|off   has macOS start it once a day
//   bun run report try <file>     one report from a file (JSON), without GitHub: to try Claude's step
//
// It never commits, pushes or writes to anyone. What it keeps is in ~/Library/Application Support.

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { close, label, NEEDS_YOU, openSites, READY, site } from "./inbox.ts";
import { reader } from "./read.ts";
import {
  aboutDetection,
  describe,
  idsOf,
  type PageReport,
  printable,
  quoted,
  type Read,
  type Site,
  triage,
} from "./report.ts";
import { draftFix, type Fix, run, wrongReadings } from "./workshop.ts";

const SITES_A_DAY = 3;
const DAY = 24 * 60 * 60_000;
/** launchd starts it at this hour, or when the Mac next wakes. */
const HOUR = 12;

const project = resolve(import.meta.dirname, "../..");
const state = join(homedir(), "Library/Application Support/Better Passwords Reports");
const fixes = join(state, "fixes");
const logFile = join(state, "log.txt");
const agent = "io.github.fanckush.betterpasswords.reports";
const agentFile = join(homedir(), "Library/LaunchAgents", `${agent}.plist`);

/** A fix waiting for review, with the reports it's for. */
interface Saved extends Fix {
  number: number;
  title: string;
  reports: PageReport[];
}

const fixFile = (number: number) => join(fixes, `${number}.json`);
/** Why a site needs you, kept here: nothing is written in its issue. */
const whyFile = (number: number) => join(fixes, `${number}.why.txt`);
const savedWhy = (number: number) => (existsSync(whyFile(number)) ? readFileSync(whyFile(number), "utf8") : undefined);
const savedFix = (number: number) =>
  existsSync(fixFile(number)) ? (JSON.parse(readFileSync(fixFile(number), "utf8")) as Saved) : undefined;

/** The reports a version fixes, by the ids the site's Worker gave them: the extension tells their senders. */
const FIXED = "apps/extension/src/report/fixed.json";

/** Adds `ids` to the ones the next version says are fixed, staged. How many are new. */
async function markFixed(ids: string[]): Promise<number> {
  const file = join(project, FIXED);
  const before = JSON.parse(readFileSync(file, "utf8")) as string[];
  const all = [...new Set([...before, ...ids])];
  if (all.length === before.length) return 0;
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  // (as the commit hook wants it: a short list goes on one line)
  await run("bunx", ["biome", "format", "--write", FIXED], { cwd: project });
  await git("add", "--", FIXED);
  return all.length - before.length;
}

/** Closed by the daily run as fixed by an earlier change, and not in FIXED yet: it never writes to the project. */
interface Untold {
  title: string;
  ids: string[];
}
const untoldFile = join(state, "untold.json");
const untold = () => (existsSync(untoldFile) ? (JSON.parse(readFileSync(untoldFile, "utf8")) as Untold[]) : []);

const reporters = (count: number) => `${count} reporter${count === 1 ? "" : "s"}`;

async function tellUntold() {
  const waiting = untold();
  const added = await markFixed(waiting.flatMap(({ ids }) => ids));
  rmSync(untoldFile, { force: true });
  if (added === 0) return console.log("Nobody to tell.");
  console.log(
    printable(
      `Staged: the next version tells ${reporters(added)}, of ${waiting.map(({ title }) => title).join(", ")}.`,
    ),
  );
}

async function fixedByHand(number: number) {
  const { title, reports } = await site(number);
  const added = await markFixed(idsOf(reports));
  await close(number);
  console.log(printable(`${title}: closed.${added > 0 ? ` Staged: the next version tells ${reporters(added)}.` : ""}`));
}

function log(line: string) {
  console.log(printable(line));
  appendFileSync(logFile, `${new Date().toISOString()}  ${printable(line)}\n`);
}

async function git(...args: string[]): Promise<string> {
  const { code, out } = await run("git", args, { cwd: project });
  if (code !== 0) throw new Error(`git ${args[0]}: ${out.trim()}`);
  return out.trim();
}

/** Which released versions of `sites`' reporters main's detection has changed since. */
async function versionsBefore(sites: Site[]): Promise<Set<string>> {
  const before = new Set<string>();
  for (const version of new Set(sites.flatMap((found) => found.reports.map((report) => report.version ?? "")))) {
    // (a stranger's text: nothing but a version, and one there was)
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) continue;
    const paths = ["apps/extension/src/autofill", "apps/extension/src/fill.ts"];
    const { code } = await run("git", ["diff", "--quiet", `extension-v${version}`, "main", "--", ...paths], {
      cwd: project,
    });
    if (code === 1) before.add(version);
  }
  return before;
}

/** The title and text go in as arguments, so nothing in them runs. */
async function notify(title: string, text: string) {
  const script = "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run";
  await run("/usr/bin/osascript", ["-e", script, printable(title), printable(text)]).catch(() => {});
}

/** Whether main already reads a saved fix's reports as that fix made them. */
function isIn(fix: Saved, read: Read): boolean {
  const pages = fix.reports.flatMap((report) => report.frames.map((frame) => read(frame.html)));
  return wrongReadings(fix.reports, fix.expected, pages).length === 0;
}

async function daily() {
  const running = join(state, "running");
  if (existsSync(running) && Date.now() - statSync(running).mtimeMs < DAY / 4) return log("already running");
  writeFileSync(running, "");
  try {
    const [read, sites, commit] = [await reader(), await openSites(), await git("rev-parse", "main")];
    const before = await versionsBefore(sites);
    let waiting = 0;
    let tried = 0;
    for (const found of sites) {
      const { number, title, labels, reports } = found;
      const fix = savedFix(number);
      if (fix && isIn(fix, read)) {
        log(`#${number} ${title}: the fix is in, closing`);
        await close(number);
        rmSync(fixFile(number));
        continue;
      }
      if (labels.includes(READY) || labels.includes(NEEDS_YOU)) {
        waiting++;
        continue;
      }
      const verdict = triage(reports, (version) => before.has(version), read);
      if (verdict.verdict === "close") {
        log(`#${number} ${title}: closed, ${verdict.why}`);
        const ids = verdict.fixed ? idsOf(aboutDetection(reports)) : [];
        if (ids.length > 0) writeFileSync(untoldFile, JSON.stringify([...untold(), { title, ids }], null, 2));
        await close(number);
      } else if (verdict.verdict === "needs you") {
        await needsYou(found, verdict.why);
        waiting++;
      } else if (tried < SITES_A_DAY) {
        tried++;
        log(`#${number} ${title}: trying`);
        // (nothing marked then: it's tried again tomorrow, and the others still get their turn)
        await tryFix(found, verdict.reports, commit).catch((error: unknown) =>
          log(`#${number} couldn't be tried: ${error instanceof Error ? error.message : error}`),
        );
      }
    }
    await remind(waiting);
  } finally {
    rmSync(running, { force: true });
  }
}

async function needsYou({ number, title }: Site, why: string) {
  log(`#${number} ${title}: needs you, ${why}`);
  writeFileSync(whyFile(number), why);
  await label(number, NEEDS_YOU);
}

async function tryFix(found: Site, reports: PageReport[], commit: string) {
  const { number, title } = found;
  const dir = join(state, "workshop");
  const result = await draftFix(reports, { project, commit, dir, log: (line) => log(`#${number} ${line}`) });
  rmSync(dir, { recursive: true, force: true });
  if (result.outcome === "needs you") return needsYou(found, result.why);
  const saved: Saved = { ...result.fix, number, title, reports };
  writeFileSync(fixFile(number), JSON.stringify(saved, null, 2));
  await label(number, READY);
  log(`#${number} fix ready: ${result.fix.summary}`);
  await notify(`Fix ready for ${title}`, `bun run report ${number}`);
}

/** Once a week at most, if anything waits. */
async function remind(waiting: number) {
  const file = join(state, "reminded");
  if (waiting === 0 || (existsSync(file) && Date.now() - statSync(file).mtimeMs < 7 * DAY)) return;
  writeFileSync(file, "");
  await notify("Reported pages", `${waiting} waiting for you. bun run report`);
}

async function list() {
  const sites = await openSites();
  const waiting = untold();
  if (waiting.length > 0) {
    const titles = waiting.map(({ title }) => title).join(", ");
    console.log(printable(`Fixed by an earlier change: ${titles}\n      tell their reporters: bun run report fixed\n`));
  }
  if (sites.length === 0) return console.log("No open reports.");
  for (const { number, title, labels, reports } of sites) {
    const ready = savedFix(number);
    const stands = ready ? "fix ready" : labels.includes(NEEDS_YOU) ? "needs you" : "not looked at yet";
    const times = `${reports.length} report${reports.length === 1 ? "" : "s"}`;
    const note = ready?.summary ?? savedWhy(number);
    console.log(printable(`#${number}  ${title}  (${times}, ${stands})${note ? `\n      ${note}` : ""}`));
  }
}

async function show(number: number) {
  const fix = savedFix(number);
  if (fix) return bringIn(fix);
  const { title, reports } = await site(number);
  const read = await reader();
  console.log(printable(`${title}\n`));
  for (const [i, report] of reports.entries()) {
    console.log(`${describe(report, read)}\n`);
    for (const [f, frame] of report.frames.entries()) {
      if (!frame.html) continue;
      const file = join(state, "pages", `${number}-${i + 1}-${f + 1}.html.txt`);
      mkdirSync(join(state, "pages"), { recursive: true });
      writeFileSync(file, frame.html);
      console.log(`  HTML: ${file}`);
    }
  }
}

async function bringIn(fix: Saved) {
  const paths = [...fix.patch.matchAll(/^diff --git a\/(.+) b\/\1$/gm)].map((match) => match[1] as string);
  if (await git("status", "--porcelain", "--", ...paths)) {
    throw new Error(`you have changes of your own in ${paths.join(", ")}: commit or set them aside first`);
  }
  const { code, out } = await run("git", ["apply", "--index", "--3way", "-"], { cwd: project, input: fix.patch });
  if (code !== 0) throw new Error(`the fix doesn't apply any more:\n${out}`);
  // (all of the site's by now, not only those the fix was made from)
  const added = await markFixed(idsOf(aboutDetection((await site(fix.number)).reports)));
  console.log(printable(`${fix.title}: ${fix.summary}\n`));
  console.log(await git("diff", "--cached", "--stat", "--", ...paths, FIXED));
  if (added > 0) console.log(`\nThe version with this fix tells ${reporters(added)}.`);
  console.log(printable(`\nStaged. Review it with git diff --cached, then:\n\n  git commit -m ${quoted(fix.message)}`));
}

async function tryFile(file: string, commit = "HEAD", model?: string) {
  const reports = [JSON.parse(readFileSync(file, "utf8")) as PageReport | PageReport[]].flat();
  const dir = join(state, `workshop-try-${process.pid}`);
  const result = await draftFix(reports, {
    project,
    commit: await git("rev-parse", commit),
    dir,
    log: (line) => console.log(line),
    ...(model ? { model } : {}),
  });
  rmSync(dir, { recursive: true, force: true });
  if (result.outcome === "needs you") return console.log(printable(`needs you: ${result.why}`));
  console.log(printable(`fixed: ${result.fix.summary}\n${result.fix.message}\n\n${result.fix.patch}`));
}

// (not marked as background work: macOS then slows it down so much that tests time out)
async function schedule(on: boolean) {
  const domain = `gui/${process.getuid?.() ?? 501}`;
  await run("/bin/launchctl", ["bootout", `${domain}/${agent}`]);
  rmSync(agentFile, { force: true });
  if (!on) return console.log("The daily run is off.");
  const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const path = [...new Set((process.env.PATH ?? "").split(":").filter((dir) => dir.startsWith("/")))].join(":");
  writeFileSync(
    agentFile,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${agent}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(process.execPath)}</string><string>${xml(import.meta.filename)}</string><string>daily</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${HOUR}</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardErrorPath</key><string>${xml(join(state, "errors.txt"))}</string>
</dict></plist>
`,
  );
  const { code, out } = await run("/bin/launchctl", ["bootstrap", domain, agentFile]);
  if (code !== 0) throw new Error(`macOS didn't take it: ${out}`);
  console.log(`The daily run is on: at ${HOUR}:00, or when your Mac next wakes. Its log: ${logFile}`);
}

const USAGE = "bun run report [<number> [fixed] | fixed | daily [on|off] | try <file> [<commit>] [<model>]]";

async function main([what, ...rest]: string[]) {
  mkdirSync(fixes, { recursive: true });
  if (what === undefined) return list();
  if (/^#?\d+$/.test(what)) {
    const number = Number(what.replace("#", ""));
    if (rest.length === 0) return show(number);
    if (rest[0] === "fixed" && rest.length === 1) return fixedByHand(number);
  }
  if (what === "fixed" && rest.length === 0) return tellUntold();
  if (what === "daily" && rest.length === 0) return daily();
  if (what === "daily" && (rest[0] === "on" || rest[0] === "off")) return schedule(rest[0] === "on");
  if (what === "try" && rest[0]) return tryFile(resolve(rest[0]), rest[1], rest[2]);
  throw new Error(USAGE);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const message = printable(error instanceof Error ? error.message : String(error));
  console.error(message);
  if (process.argv[2] === "daily" && existsSync(state)) log(`stopped: ${message}`);
  process.exit(1);
});
