import { describe, expect, it, vi } from "vitest";
import {
  contributions,
  references,
  repositoryOf,
  thanks,
  thanksQuery,
  thanksSection,
} from "../../../release/thanks.js";

const asFetch = (mock: unknown) => mock as typeof globalThis.fetch;
const user = (login: string) => ({ __typename: login.endsWith("[bot]") ? "Bot" : "User", login });
const pr = (number: number, author: string, closes: [number, string][] = []) => ({
  number,
  merged: true,
  author: user(author),
  closingIssuesReferences: { nodes: closes.map(([n, a]) => ({ number: n, author: user(a) })) },
});
const commit = (authors: string[], pulls: ReturnType<typeof pr>[] = []) => ({
  authors: { nodes: authors.map((login) => ({ user: { login } })) },
  associatedPullRequests: { nodes: pulls },
});

describe("references", () => {
  it("finds each issue or PR a message mentions once", () => {
    expect(references("fix: recognize CJK signup forms (#51)\n\nFixes #44, refs #51")).toEqual([51, 44]);
    expect(references("feat: no refs, not even a color like #fff")).toEqual([]);
  });
});

describe("thanksQuery", () => {
  it("asks only for real commit hashes and numbers", () => {
    const query = thanksQuery(["abcdef1", 'x") { evil }'], [7]);
    expect(query).toContain('c0: object(oid: "abcdef1")');
    expect(query).not.toContain("evil");
    expect(query).toContain("r7: issueOrPullRequest(number: 7)");
  });
});

describe("thanksSection", () => {
  it("thanks PR authors, co-authors and the reporters of the issues they close", () => {
    const people = contributions({
      c0: commit(["JesseZen"], [pr(51, "JesseZen", [[44, "reporter"]])]),
      c1: commit(["leonideang", "co-author"], [pr(22, "leonideang")]),
      c2: commit(["leonideang"], [pr(21, "leonideang")]),
    });
    expect(thanksSection(people)).toBe(
      [
        "### Thank you",
        "",
        "* @co-author for #22",
        "* @JesseZen for #51",
        "* @leonideang for #21 and #22",
        "* @reporter for reporting #44",
        "",
      ].join("\n"),
    );
  });

  it("leaves out the maintainer, bots and someone reporting their own PR's issue", () => {
    const people = contributions({
      c0: commit(["fanckush"], [pr(39, "fanckush", [[38, "fanckush"]])]),
      c1: commit(["renovate[bot]"], [pr(40, "renovate[bot]")]),
      c2: commit(["bewa1t"], [pr(37, "bewa1t", [[36, "bewa1t"]])]),
    });
    expect(thanksSection(people, ["FANCKUSH"])).toBe("### Thank you\n\n* @bewa1t for #37\n");
  });

  it("credits a commit pushed without a PR, and issues it mentions", () => {
    const people = contributions(
      {
        c0: commit(["dddd-zdf"]),
        r18: { __typename: "Issue", number: 18, author: user("someone") },
        r19: { __typename: "PullRequest", number: 19, author: user("dddd-zdf") },
        r20: null,
      },
      ["0123456789abcdef"],
    );
    expect(thanksSection(people)).toBe(
      "### Thank you\n\n* @dddd-zdf for #19 and 0123456\n* @someone for reporting #18\n",
    );
  });

  it("is empty when there's nobody to thank", () => {
    expect(thanksSection(contributions({ c0: commit(["fanckush"]) }, ["abcdef1"]), ["fanckush"])).toBe("");
  });
});

describe("thanks", () => {
  const logger = { log: vi.fn() };
  const options = { repositoryUrl: "https://github.com/fanckush/better-passwords-extension.git", token: "t", logger };
  const commits = [{ hash: "abcdef1234", message: "fix: x (#51)" }];

  it("asks GitHub about the release's commits", async () => {
    const fetch = vi.fn(async (_url: string, init: { body: string }) => {
      expect(JSON.parse(init.body).variables).toEqual({ owner: "fanckush", name: "better-passwords-extension" });
      return Response.json({ data: { repository: { c0: commit(["JesseZen"], [pr(51, "JesseZen")]) } } });
    });
    expect(await thanks(commits, { ...options, fetch: asFetch(fetch) })).toBe("### Thank you\n\n* @JesseZen for #51\n");
  });

  it("gives up quietly without a token or when GitHub fails", async () => {
    const fetch = vi.fn(async () => Response.json({ errors: [{ message: "rate limited" }] }, { status: 403 }));
    expect(await thanks(commits, { ...options, token: undefined, fetch: asFetch(fetch) })).toBe("");
    expect(await thanks(commits, { ...options, fetch: asFetch(fetch) })).toBe("");
    expect(logger.log).toHaveBeenCalledWith(expect.stringContaining("rate limited"));
  });
});

describe("repositoryOf", () => {
  it("reads owner and name from https and ssh URLs", () => {
    expect(repositoryOf("git@github.com:fanckush/better-passwords-extension.git")).toEqual({
      owner: "fanckush",
      name: "better-passwords-extension",
    });
    expect(repositoryOf("https://gitlab.com/a/b")).toBeUndefined();
  });
});
