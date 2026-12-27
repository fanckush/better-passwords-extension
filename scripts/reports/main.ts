// Reports of pages the extension gets wrong, from your side (docs/reports.md):
//
//   bun run report                what's ready to review, or waits for you
//   bun run report <number>       brings that site's fix into the project, staged; with no fix, shows the report
//   bun run report <number> fixed you fixed that site: the next version tells its reporters, and the issue closes
//   bun run report fixed          the same for the reports the daily run closed by itself
//
//   Without a fix, one of these ends it. The next version tells its reporters that too:
//   bun run report <number> unclear           you couldn't reproduce it
//   bun run report <number> not-ours <cause>  only someone else can change it: apple, or setting (the user's own)
//   bun run report <number> ask [question|help] ["…"]
//                                 drafts a public issue: you couldn't reproduce it, or have a question or need
//                                 help, in your words. "ask yes" then opens it
//   bun run report <number> drop  a test, or nothing in it: nobody is told
//
//   bun run report daily          the daily run, now: up to 3 sites, with Claude
//   bun run report daily on|off   has macOS start it once a day
//   bun run report try <file>     one report from a file (JSON), without GitHub: to try Claude's step
//
// It never commits or pushes, and writes in public only with "ask yes". What it keeps is in ~/Library/Application Support.

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  type Answer,
  type Answers,
  ASKED_WHY,
  type AskedWhy,
  NOT_OURS_CAUSES,
  type NotOursCause,
} from "../../apps/extension/src/report/sent.ts";
import {
  ASKED,
  close,
  DROPPED,
  end,
  isOpen,
  label,
  NEEDS_YOU,
  NOT_OURS,
  openPublic,
  openSites,
  publicAddress,
  READY,
  site,
  sitesNotOurs,
  UNCLEAR,
} from "./inbox.ts";
import { askable, brief, DRAFT, type Draft, refusal, siteToName, WRITER, withFooter, wrongWith } from "./public.ts";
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
import { draftFix, type Fix, run, runClaude, wrongReadings } from "./workshop.ts";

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

/** How other reports ended, by the same ids: the extension tells their senders that. */
const ANSWERS = "apps/extension/src/report/answers.json";
const answersNow = () => JSON.parse(readFileSync(join(project, ANSWERS), "utf8")) as Answers;

/** Adds how `ids` ended to what the next version says, staged. How many are new. */
async function markAnswered(ids: string[], answer: Answer): Promise<number> {
  const before = answersNow();
  const changed = ids.filter((id) => JSON.stringify(before[id]) !== JSON.stringify(answer));
  if (changed.length === 0) return 0;
  const all = { ...before, ...Object.fromEntries(changed.map((id) => [id, answer])) };
  writeFileSync(join(project, ANSWERS), `${JSON.stringify(all, null, 2)}\n`);
  await run("bunx", ["biome", "format", "--write", ANSWERS], { cwd: project });
  await git("add", "--", ANSWERS);
  return changed.length;
}

/** Closed by the daily run, and not in FIXED or ANSWERS yet: it never writes to the project. */
interface Untold {
  title: string;
  ids: string[];
  /** Without: fixed by an earlier change. */
  answer?: Answer;
}
const untoldFile = join(state, "untold.json");
const untold = () => (existsSync(untoldFile) ? (JSON.parse(readFileSync(untoldFile, "utf8")) as Untold[]) : []);

const reporters = (count: number) => `${count} reporter${count === 1 ? "" : "s"}`;

async function tellUntold() {
  const waiting = untold();
  let added = await markFixed(waiting.flatMap(({ ids, answer }) => (answer ? [] : ids)));
  for (const { ids, answer } of waiting) if (answer) added += await markAnswered(ids, answer);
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
  console.log(printable(`${title}: closed.${told(added)}`));
  const asked = publicIssues()[title];
  if (asked) console.log(`Its public issue is yours to close: ${publicAddress(asked)}`);
}

const told = (added: number) => (added > 0 ? ` Staged: the next version tells ${reporters(added)}.` : "");

/** Ends a site's reports without a fix. */
async function endAs(number: number, how: string, answer?: Answer) {
  const { title, reports } = await site(number);
  const added = answer ? await markAnswered(idsOf(reports), answer) : 0;
  await end(number, how);
  console.log(printable(`${title}: closed.${told(added)}`));
}

/** The public issue of each site that has one, by its private issue's title. */
const publicFile = join(state, "public.json");
const publicIssues = () =>
  existsSync(publicFile) ? (JSON.parse(readFileSync(publicFile, "utf8")) as Record<string, number>) : {};

/** A public issue waiting for your yes: you may change its text there first. */
interface Asking extends Draft {
  why: AskedWhy;
}
const askFile = (number: number) => join(state, "asks", `${number}.json`);

async function ask(number: number, [first = "", ...rest]: string[]) {
  if (first === "yes" && rest.length === 0) return askInPublic(number);
  const why = ASKED_WHY.find((of) => of === first && of !== "unclear") ?? "unclear";
  const words = (why === "unclear" ? [first, ...rest] : rest).join(" ").trim();
  const { title, reports } = await site(number);
  const refused = refusal(reports, why, words);
  if (refused) throw new Error(`${title}: can't be asked in public, ${refused}`);
  const known = publicIssues()[title];
  if (known && (await isOpen(known))) {
    // one place to answer: what's new to ask goes there, in your own words
    await endAs(number, ASKED, { end: "asked", issue: known, why });
    return console.log(`It has a public issue already: ${publicAddress(known)}`);
  }
  // an empty folder: it's to know nothing but the brief
  const cwd = join(state, "writer");
  rmSync(cwd, { recursive: true, force: true });
  mkdirSync(cwd, { recursive: true });
  const { answer } = await runClaude<Draft>(brief(reports, why, words), {
    args: ["--tools", "", "--no-session-persistence", "--system-prompt", WRITER],
    schema: DRAFT,
    cwd,
    minutes: 5,
  });
  const wrong = wrongWith(answer, siteToName(askable(reports)) ?? "", notesOf(reports));
  mkdirSync(join(state, "asks"), { recursive: true });
  const draft: Asking = { why, ...withFooter(answer) };
  writeFileSync(askFile(number), JSON.stringify(draft, null, 2));
  console.log(printable(`${draft.title}\n\n${draft.body}\n`));
  if (wrong) console.log(printable(`Not fit to publish: ${wrong}.`));
  console.log(
    `To change it: ${askFile(number)}, or ask again. To open it, in public: bun run report ${number} ask yes`,
  );
}

const notesOf = (reports: PageReport[]) => reports.flatMap((report) => (report.note ? [report.note] : []));

async function askInPublic(number: number) {
  if (!existsSync(askFile(number))) throw new Error(`nothing drafted yet: bun run report ${number} ask`);
  const { why, ...draft } = JSON.parse(readFileSync(askFile(number), "utf8")) as Asking;
  const { title, reports } = await site(number);
  const named = siteToName(askable(reports));
  const wrong = named === undefined ? "it's about a private address" : wrongWith(draft, named, notesOf(reports));
  if (wrong) throw new Error(`not published: ${wrong}`);
  const issue = await openPublic(draft);
  // (first of all: a second try must find it, not open another)
  writeFileSync(publicFile, JSON.stringify({ ...publicIssues(), [title]: issue }, null, 2));
  rmSync(askFile(number));
  console.log(`Opened ${publicAddress(issue)}`);
  await endAs(number, ASKED, { end: "asked", issue, why });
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
        const { answer } = verdict;
        const ids = answer ? idsOf(reports) : verdict.fixed ? idsOf(aboutDetection(reports)) : [];
        tellLater({ title, ids, ...(answer ? { answer } : {}) });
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
    await answerNotOurs();
    await remind(waiting);
  } finally {
    rmSync(running, { force: true });
  }
}

function tellLater(more: Untold) {
  if (more.ids.length > 0) writeFileSync(untoldFile, JSON.stringify([...untold(), more], null, 2));
}

/** Reports of a problem only someone else can fix, since it was ended as that: they get the same answer. */
async function answerNotOurs() {
  const answers = answersNow();
  const waiting = new Set(untold().flatMap(({ ids }) => ids));
  for (const { number, title, reports } of await sitesNotOurs()) {
    const ids = idsOf(reports);
    const answer = ids.map((id) => answers[id]).find((of) => of?.end === "not-ours");
    const more = ids.filter((id) => !answers[id] && !waiting.has(id));
    if (!answer || more.length === 0) continue;
    log(`#${number} ${title}: reported again, not ours`);
    tellLater({ title, ids: more, answer });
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
    console.log(printable(`Closed by the daily run: ${titles}\n      tell their reporters: bun run report fixed\n`));
  }
  if (sites.length === 0) return console.log("No open reports.");
  // (the oldest first: every one of them is to end)
  for (const { number, title, labels, reports } of sites.sort((a, b) => a.number - b.number)) {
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
  console.log(`To end it: bun run report ${number} ${ENDINGS}`);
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

const ENDINGS = 'fixed | ask [question|help] ["…"] | unclear | not-ours <cause> | drop';
const USAGE = `bun run report [<number> [${ENDINGS}] | fixed | daily [on|off] | try <file> [<commit>] [<model>]]`;

async function main([what, ...rest]: string[]) {
  mkdirSync(fixes, { recursive: true });
  if (what === undefined) return list();
  if (/^#?\d+$/.test(what)) {
    const number = Number(what.replace("#", ""));
    if (rest.length === 0) return show(number);
    if (rest[0] === "ask") return ask(number, rest.slice(1));
    if (rest[0] === "fixed" && rest.length === 1) return fixedByHand(number);
    if (rest[0] === "unclear" && rest.length === 1) return endAs(number, UNCLEAR, { end: "unclear" });
    if (rest[0] === "drop" && rest.length === 1) return endAs(number, DROPPED);
    if (rest[0] === "not-ours") {
      const cause = NOT_OURS_CAUSES.find((of): of is NotOursCause => of === rest[1]);
      if (!cause) throw new Error(`whose is it? ${NOT_OURS_CAUSES.join(" or ")}`);
      return endAs(number, NOT_OURS, { end: "not-ours", cause });
    }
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
