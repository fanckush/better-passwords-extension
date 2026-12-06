// Whether a component has a release due: its commits since its last stable tag, read the way
// semantic-release reads them (component-commits.js). CI asks this before starting a release job,
// so the companion's macOS runner only starts when there's a companion release to make.
//
//   bun scripts/release/pending.js extension companion   → extension=minor, companion= (in $GITHUB_OUTPUT)

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { analyzeCommits } from "./component-commits.js";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

/** The component's last stable release tag, if any. Betas don't count: main releases from stable. */
export function lastTag(component) {
  try {
    return git("describe", "--tags", "--abbrev=0", "--match", `${component}-v[0-9]*`, "--exclude", "*-*-*").trim();
  } catch {
    return undefined;
  }
}

/** Commits after `tag` (all of them without one), as semantic-release hands them to plugins. */
export function commitsSince(tag) {
  const log = git("log", "--format=%H%x00%B%x1e", ...(tag ? [`${tag}..HEAD`] : ["HEAD"]));
  return log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash = "", message = ""] = entry.split("\0");
      return { hash, message };
    });
}

/** "major", "minor", "patch", or null when the component has nothing to release. */
export function pending(component, commits) {
  const logger = { log() {}, error() {}, warn() {}, success() {} };
  return analyzeCommits({ component, preset: "conventionalcommits" }, { commits, logger, cwd: process.cwd() });
}

if (import.meta.main) {
  for (const component of process.argv.slice(2)) {
    const tag = lastTag(component);
    const type = (await pending(component, commitsSince(tag))) ?? "";
    console.log(`${component}: ${type || "nothing to release"} since ${tag ?? "the first commit"}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${component}=${type}\n`);
  }
}
