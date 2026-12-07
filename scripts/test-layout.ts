// Keeps each kind of test in its own place (docs/testing.md), so whoever copies a test copies the
// right kind: in each part of the repo, test/unit, test/integration, and the extension's test/e2e.
// A unit test exercises modules alone: it never loads a page (entrypoints/) or the page harness.
//
//   bun scripts/test-layout.ts      → lists what's out of place, and fails if anything is

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const PLACES: { kind: string; file: RegExp; place: RegExp }[] = [
  // Vitest
  { kind: "unit or integration test", file: /\.test\.[jt]s$/, place: /(^|\/)test\/(unit|integration)\// },
  // Playwright: the extension's e2e tests, and the store media it captures (not tests)
  { kind: "e2e test", file: /\.spec\.[jt]s$/, place: /^apps\/extension\/(test\/e2e|media)\// },
];

/** What a unit test may not import: pages, and the harness that runs them. */
const NOT_IN_UNIT =
  /^\s*(?:import\s[^;]*?from\s*|(?:await\s+)?import\(\s*)["'`][^"'`]*(?:\/entrypoints\/|\/support\/page\.ts)/m;

/** What's wrong with these files (paths from the repo's root), one line each. */
export function misplaced(paths: string[], read: (path: string) => string): string[] {
  const problems: string[] = [];
  for (const path of paths) {
    const rule = PLACES.find(({ file }) => file.test(path));
    if (!rule) continue;
    if (!rule.place.test(path)) {
      problems.push(`${path}: a ${rule.kind} goes in test/unit, test/integration or test/e2e`);
      continue;
    }
    if (/(^|\/)test\/unit\//.test(path) && NOT_IN_UNIT.test(read(path))) {
      problems.push(`${path}: a unit test doesn't load pages; one that does goes in test/integration`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const problems = misplaced(files, (path) => readFileSync(path, "utf8"));
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
}
