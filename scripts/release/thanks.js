// Thanks the people behind a release at the end of its notes: whoever wrote or co-wrote its
// commits and pull requests, and whoever reported the issues they close. The maintainer and bots
// are left out. One GitHub GraphQL query finds them all; without a token, or if GitHub fails,
// the notes go out without the section rather than holding the release back.

const SHA = /^[0-9a-f]{7,40}$/;
const REFERENCE = /#(\d+)\b/g;

/** Issue and PR numbers a commit message refers to, e.g. "fix: x (#51)" or "Fixes #44". */
export function references(message) {
  return [...new Set([...message.matchAll(REFERENCE)].map((match) => Number(match[1])))];
}

/** The GraphQL query for these commits and the issue or PR numbers their messages mention. */
export function thanksQuery(hashes, numbers) {
  const commits = hashes
    .filter((hash) => SHA.test(hash))
    .map(
      (hash, i) => `c${i}: object(oid: "${hash}") { ... on Commit {
        authors(first: 10) { nodes { user { login } } }
        associatedPullRequests(first: 3) { nodes { number merged author { __typename login }
          closingIssuesReferences(first: 10) { nodes { number author { __typename login } } } } }
      } }`,
    );
  const issues = numbers.map(
    (n) => `r${n}: issueOrPullRequest(number: ${Number(n)}) { __typename
      ... on Issue { number author { __typename login } }
      ... on PullRequest { number author { __typename login } }
    }`,
  );
  return `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
    ${[...commits, ...issues].join("\n")}
  } }`;
}

const human = (author) => Boolean(author?.login) && author.__typename !== "Bot" && !author.login.endsWith("[bot]");

/**
 * Who did what, from the query's answer for `hashes`: a map of login to the PRs they wrote (or the
 * commits, when one came without a PR) and the issues they reported.
 */
export function contributions(repository, hashes = []) {
  const people = new Map();
  const person = (login) => {
    if (!people.has(login)) people.set(login, { wrote: new Set(), reported: new Set() });
    return people.get(login);
  };
  for (const [key, node] of Object.entries(repository ?? {})) {
    if (!node) continue;
    if (key.startsWith("r")) {
      // a bare reference: an issue's author reported it, a PR's author wrote it
      if (!human(node.author)) continue;
      const { wrote, reported } = person(node.author.login);
      (node.__typename === "Issue" ? reported : wrote).add(`#${node.number}`);
      continue;
    }
    const pulls = (node.associatedPullRequests?.nodes ?? []).filter((pr) => pr.merged);
    const hash = hashes[Number(key.slice(1))];
    const credit = pulls.length > 0 ? pulls.map((pr) => `#${pr.number}`) : hash ? [hash.slice(0, 7)] : [];
    // the commit's authors, co-authors included
    for (const { user } of node.authors?.nodes ?? []) {
      if (human(user)) for (const item of credit) person(user.login).wrote.add(item);
    }
    for (const pr of pulls) {
      if (human(pr.author)) person(pr.author.login).wrote.add(`#${pr.number}`);
      for (const issue of pr.closingIssuesReferences?.nodes ?? []) {
        // reporting the issue your own PR fixes is part of writing it
        if (human(issue.author) && issue.author.login !== pr.author?.login) {
          person(issue.author.login).reported.add(`#${issue.number}`);
        }
      }
    }
  }
  return people;
}

const list = (items) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
// PRs and issues by number, then commits
const byNumber = (a, b) =>
  a.startsWith("#") && b.startsWith("#") ? Number(a.slice(1)) - Number(b.slice(1)) : a.startsWith("#") ? -1 : 1;

/** The notes' closing section, or "" when there's nobody to thank. */
export function thanksSection(people, exclude = []) {
  const skip = new Set(exclude.map((login) => login.toLowerCase()));
  const lines = [...people]
    .filter(([login, { wrote, reported }]) => !skip.has(login.toLowerCase()) && (wrote.size || reported.size))
    .sort(([a], [b]) => a.localeCompare(b, "en", { sensitivity: "base" }))
    .map(([login, { wrote, reported }]) => {
      const parts = [];
      if (wrote.size) parts.push(list([...wrote].sort(byNumber)));
      if (reported.size) parts.push(`reporting ${list([...reported].sort(byNumber))}`);
      return `* @${login} for ${parts.join(" and for ")}`;
    });
  return lines.length ? `### Thank you\n\n${lines.join("\n")}\n` : "";
}

/** `owner/name` of a GitHub repository URL, as semantic-release has it. */
export function repositoryOf(url) {
  const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url ?? "");
  return match ? { owner: match[1], name: match[2] } : undefined;
}

/**
 * The thanks for a release's commits. Never throws: a release isn't held back by its notes.
 * `exclude` adds logins to the repository owner, who is always left out.
 */
export async function thanks(commits, { repositoryUrl, token, logger, exclude = [], fetch = globalThis.fetch }) {
  const repository = repositoryOf(repositoryUrl);
  if (!repository || !token || commits.length === 0) return "";
  try {
    const hashes = commits.map((commit) => commit.hash);
    const numbers = [...new Set(commits.flatMap((commit) => references(commit.message)))];
    const response = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { authorization: `bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ query: thanksQuery(hashes, numbers), variables: repository }),
    });
    const body = await response.json();
    // A number that's neither an issue nor a PR only nulls its own field; anything else is an error.
    if (!response.ok || !body.data) throw new Error(JSON.stringify(body.errors ?? response.status));
    const valid = hashes.filter((hash) => SHA.test(hash));
    return thanksSection(contributions(body.data.repository, valid), [repository.owner, ...exclude]);
  } catch (error) {
    logger.log(`Leaving the thanks out of the notes: ${error instanceof Error ? error.message : error}`);
    return "";
  }
}
