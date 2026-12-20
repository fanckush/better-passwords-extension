// The private repository the reports are filed in, through the GitHub CLI's sign-in (docs/reports.md).
// Only labels and open or closed change here: nothing is written to anyone.

import { parseReport, type Site } from "./report.ts";
import { run } from "./workshop.ts";

export const REPO = process.env.REPORTS_REPO ?? "fanckush/better-passwords-reports";

export const READY = "fix ready";
export const NEEDS_YOU = "needs you";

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
  const pages = await gh("--paginate", "--slurp", `repos/${REPO}/issues?state=open&per_page=100`);
  const issues = (JSON.parse(pages) as Issue[][]).flat();
  const sites: Site[] = [];
  for (const issue of issues) sites.push(await siteOf(issue));
  return sites.sort((a, b) => b.reports.length - a.reports.length || a.number - b.number);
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
