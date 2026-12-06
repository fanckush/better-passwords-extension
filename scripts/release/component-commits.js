// A semantic-release plugin that releases one component of this repo from its own commits.
//
// Commits scoped `(companion)` belong to the Mac companion app. Every other commit belongs to
// the extension, which bundles the shared packages. This plugin filters the commits, then hands
// them to the standard commit analyzer and release-notes generator, so both the version bump
// and the notes only cover that component. The notes end by thanking the people behind the
// component's commits (see thanks.js). component-github.js does the same for the GitHub
// plugin, so release comments and labels only land on that component's issues and PRs.
//
// Usage in release.config.js: ["<path>/component-commits.js", { component: "companion", preset: "conventionalcommits" }]

import * as analyzer from "@semantic-release/commit-analyzer";
import * as notes from "@semantic-release/release-notes-generator";
import { thanks } from "./thanks.js";

const HEADER = /^\w+(?:\(([^)]*)\))?!?:/;

/** The component a commit message belongs to. */
export function componentOf(message) {
  const scope = HEADER.exec(message.split("\n", 1)[0] ?? "")?.[1];
  return scope === "companion" ? "companion" : "extension";
}

/** Splits off the `component` option and narrows the context's commits to that component. */
export function only(pluginConfig, context) {
  const { component, ...rest } = pluginConfig;
  if (component !== "companion" && component !== "extension") {
    throw new Error(`component-commits: unknown component ${JSON.stringify(component)}`);
  }
  // Steps that run before commits are loaded (verifyConditions, an early fail) have none to narrow.
  if (!context.commits) return [rest, context];
  const commits = context.commits.filter((commit) => componentOf(commit.message) === component);
  return [rest, { ...context, commits }];
}

export function analyzeCommits(pluginConfig, context) {
  return analyzer.analyzeCommits(...only(pluginConfig, context));
}

export async function generateNotes(pluginConfig, context) {
  const [{ thanks: thanksConfig = {}, ...config }, narrowed] = only(pluginConfig, context);
  const [changes, people] = await Promise.all([
    notes.generateNotes(config, narrowed),
    thanks(narrowed.commits ?? [], {
      repositoryUrl: narrowed.options?.repositoryUrl,
      token: narrowed.env?.GITHUB_TOKEN ?? narrowed.env?.GH_TOKEN,
      logger: narrowed.logger,
      exclude: thanksConfig.exclude,
    }),
  ]);
  return people ? `${changes.trimEnd()}\n\n${people}` : changes;
}
