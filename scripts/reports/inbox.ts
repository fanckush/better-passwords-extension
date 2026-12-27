// The private repository the reports are filed in, through the GitHub CLI's sign-in (docs/reports.md).
// Only labels and open or closed change there. The public repository gets an issue only from `ask`, once
// you've read it (public.ts).

import { parseReport, type Site } from "./report.ts";
import { run } from "./workshop.ts";

export const REPO = process.env.REPORTS_REPO ?? "fanckush/better-passwords-reports";

export const READY = "fix ready";
export const NEEDS_YOU = "needs you";

/**
 * How an issue ended, unless it was fixed. The site's Worker goes by these when another report of the
 * site comes in (apps/site/reports.js).
 */
export const ASKED = "asked";
export const UNCLEAR = "can't reproduce";
export const NOT_OURS = "not ours";
export const DROPPED = "dropped";

/** Where people ask and answer in public. */
const PUBLIC_REPO = "fanckush/better-passwords-extension";
/** Tells the issues we open there about a report from those people open themselves. */
const FROM_REPORT = "report";

async function gh(...args: string[]): Promise<string> {
  const { code, out } = await run("gh", ["api", ...args], { minutes: 2 });
  if (code !== 0) throw new Error(`GitHub: ${out.trim().slice(0, 300)}`);
  return out;
}

interface Issue {
  number: number;
  title: string;
  body: string | null;
  comments: number;
  labels: { name: string }[];
}

async function siteOf(issue: Issue): Promise<Site> {
  const texts = [issue.body ?? ""];
  if (issue.comments > 0) {
    const pages = await gh("--paginate", "--slurp", `repos/${REPO}/issues/${issue.number}/comments?per_page=100`);
    texts.push(...(JSON.parse(pages) as { body: string | null }[][]).flat().map((comment) => comment.body ?? ""));
  }
  return {
    number: issue.number,
    title: issue.title,
    labels: issue.labels.map((label) => label.name),
    reports: texts.map(parseReport).filter((report) => report !== undefined),
  };
}

/** The open issues, the most reported first. */
export async function openSites(): Promise<Site[]> {
  const sites = await sitesOf("state=open");
  return sites.sort((a, b) => b.reports.length - a.reports.length || a.number - b.number);
}

/** The closed ones only someone else can fix: reports of the same problem still come in there. */
export const sitesNotOurs = () => sitesOf(`state=closed&labels=${encodeURIComponent(NOT_OURS)}`);

async function sitesOf(which: string): Promise<Site[]> {
  const pages = await gh("--paginate", "--slurp", `repos/${REPO}/issues?${which}&per_page=100`);
  const issues = (JSON.parse(pages) as Issue[][]).flat();
  const sites: Site[] = [];
  for (const issue of issues) sites.push(await siteOf(issue));
  return sites;
}

export async function site(number: number): Promise<Site> {
  return siteOf(JSON.parse(await gh(`repos/${REPO}/issues/${number}`)) as Issue);
}

export async function label(number: number, name: string): Promise<void> {
  await gh("--method", "POST", `repos/${REPO}/issues/${number}/labels`, "-f", `labels[]=${name}`);
}

export async function close(number: number): Promise<void> {
  await gh("--method", "PATCH", `repos/${REPO}/issues/${number}`, "-f", "state=closed");
}

/** Closes an issue as ended by something else than a fix. */
export async function end(number: number, how: string): Promise<void> {
  await label(number, how);
  await close(number);
}

/** Opens a public issue. Its number. */
export async function openPublic({ title, body }: { title: string; body: string }): Promise<number> {
  const made = await gh(
    ...["--method", "POST", `repos/${PUBLIC_REPO}/issues`],
    ...["-f", `title=${title}`, "-f", `body=${body}`, "-f", `labels[]=${FROM_REPORT}`],
  );
  return (JSON.parse(made) as Issue).number;
}

export const publicAddress = (number: number) => `https://github.com/${PUBLIC_REPO}/issues/${number}`;

/** Whether people can still answer there. */
export async function isOpen(number: number): Promise<boolean> {
  return (JSON.parse(await gh(`repos/${PUBLIC_REPO}/issues/${number}`)) as { state: string }).state === "open";
}
