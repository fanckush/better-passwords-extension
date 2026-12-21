// POST /report: "Report this page" in the extension (docs/reports.md). Each report becomes an issue
// in a private GitHub repository, one issue per site; a site's later reports are comments on it.
//
// Anyone can post here, so nothing in a report is trusted: it's rebuilt from the fields below, with
// their sizes limited, and goes into the issue as JSON in a code block it can't get out of. Nobody's
// address is kept; the rate limits only count requests (see wrangler.jsonc).
//
// Needs the secret REPORTS_TOKEN (a fine-grained GitHub token for that repository alone, with
// Issues: read and write) and the variable REPORTS_REPO.

const GITHUB = "https://api.github.com";
/** In characters. GitHub takes 65,536 in an issue, and the extension sends at most 55,000. */
const MAX_REPORT = 60_000;
/** In bytes: text in some languages takes three a character. */
const MAX_BYTES = 4 * MAX_REPORT;
const MAX_FRAMES = 8;
const MAX_FIELDS = 400;

const PROBLEMS = ["no-suggestions", "wrong-suggestions", "wrong-fill", "no-fill", "covered", "not-saved", "other"];
/** The user's own words (MAX_NOTE in the extension's src/report/types.ts). */
const MAX_NOTE = 1_000;
const FILLED = ["login", "password", "email", "code", "card"];
const FILL_RESULTS = ["filled", "menu-hidden", "no-fields", "origin-mismatch", "needs-password", "error", "other"];
const KINDS = ["login", "new-password", "email", "one-time-code", "card"];
const PARTS = ["number", "holder", "given-name", "family-name", "expiry", "exp-month", "exp-year", "code"];

export async function receiveReport(request, env) {
  // web pages can't post here (a browser says where a request is from); anything else could pretend
  const origin = request.headers.get("Origin") ?? "";
  if (!/^(chrome|moz)-extension:\/\/[\w-]+$/.test(origin)) return answer(403, "Only the extension reports pages.");
  const reply = (status, text) => answer(status, text, origin);
  if (request.method !== "POST") return reply(405, "Only POST.");
  if (!env.REPORTS_TOKEN || !env.REPORTS_REPO) return reply(503, "Reports aren't set up.");

  const length = Number(request.headers.get("Content-Length"));
  if (!(length > 0)) return reply(411, "How long is it?");
  if (length > MAX_BYTES) return reply(413, "Too long.");

  const address = request.headers.get("CF-Connecting-IP") ?? "unknown";
  for (const [limit, key] of [
    [env.REPORTS_PER_SENDER, address],
    [env.REPORTS_IN_ALL, "all"],
  ]) {
    if (!(await limit.limit({ key })).success) return reply(429, "Too many reports. Try again in a minute.");
  }

  const text = await request.text();
  if (text.length > MAX_REPORT) return reply(413, "Too long.");
  const report = checkedReport(text);
  if (!report) return reply(400, "Not a report.");
  // random, and only in the issue and the reporter's own browser, which looks for it among the fixed
  // ones in later versions (src/report/sent.ts): it says nothing about who that is
  const id = newId();
  try {
    await file({ ...report, id }, env);
  } catch (error) {
    console.error(String(error));
    return reply(502, "GitHub didn't take it.");
  }
  return reply(201, JSON.stringify({ id }));
}

const newId = () =>
  [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

function answer(status, text, origin) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain", ...(origin ? { "Access-Control-Allow-Origin": origin } : {}) },
  });
}

// --- checking ---------------------------------------------------------------------------------------

const string = (value, max) => (typeof value === "string" ? value.slice(0, max) : undefined);
const one = (value, of) => (of.includes(value) ? value : undefined);
const whole = (value, max) => (Number.isInteger(value) && value >= 0 && value <= max ? value : undefined);
const yes = (value) => (value === true ? true : undefined);
/** "Google Chrome 158.0.8127.36", "macOS 27.2.1": no room for anything else. */
const version = (value) => (typeof value === "string" && /^[\w .()-]{1,60}$/.test(value) ? value : undefined);
/** Without what isn't there. */
const only = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

/** Only where the page is, whatever came with it. "" where that wasn't said. */
function pageAddress(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return "";
  const url = new URL(value);
  return /^https?:$/.test(url.protocol) ? `${url.origin}${url.pathname}`.slice(0, 500) : "";
}

const reading = (value) =>
  only({
    kind: one(value.kind, KINDS),
    part: one(value.part, PARTS),
    unsure: yes(value.unsure),
    signIn: yes(value.signIn),
  });

function checkedFrame(frame) {
  return only({
    url: pageAddress(frame.url),
    top: yes(frame.top),
    width: whole(frame.width, 100_000),
    height: whole(frame.height, 100_000),
    inactive: yes(frame.inactive),
    html: string(frame.html, MAX_REPORT) ?? "",
    cut: yes(frame.cut),
    fields: list(frame.fields, MAX_FIELDS).map((field) =>
      only({
        n: whole(field.n, MAX_FIELDS),
        ...reading(field),
        focused: yes(field.focused),
        copy: isObject(field.copy) ? reading(field.copy) : undefined,
      }),
    ),
  });
}

/** Words, and the lines between them: no other control characters, which could hide what it says. */
function note(value) {
  if (typeof value !== "string") return undefined;
  const text = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, (char) => (char === "\n" || char === "\t" ? char : ""))
    .trim()
    .slice(0, MAX_NOTE)
    .trim();
  return text === "" ? undefined : text;
}

function lastFill(value) {
  if (!isObject(value)) return undefined;
  const fill = only({
    what: one(value.what, FILLED),
    from: one(value.from, ["menu", "popup"]),
    result: one(value.result, FILL_RESULTS),
    ago: whole(value.ago, 3_600),
  });
  return Object.keys(fill).length === 4 ? fill : undefined;
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value, max) => (Array.isArray(value) ? value.filter(isObject).slice(0, max) : []);

/** The report in `text` with only what a report has, or undefined if it isn't one. */
export function checkedReport(text) {
  let sent;
  try {
    sent = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(sent) || sent.format !== 1 || !PROBLEMS.includes(sent.problem)) return undefined;
  return only({
    format: 1,
    problem: sent.problem,
    url: pageAddress(sent.url),
    version: version(sent.version),
    browser: version(sent.browser),
    os: version(sent.os),
    suggestions: one(sent.suggestions, ["on", "icon", "off"]),
    unlocked: typeof sent.unlocked === "boolean" ? sent.unlocked : undefined,
    frames: sent.withoutPage === true ? [] : list(sent.frames, MAX_FRAMES).map(checkedFrame),
    withoutPage: yes(sent.withoutPage),
    note: note(sent.note),
    lastFill: lastFill(sent.lastFill),
  });
}

// --- filing -----------------------------------------------------------------------------------------

/**
 * `text` in a code block it can't get out of: its fence is longer than any run of backticks in it.
 * GitHub shows what's in one as it is: no links, no mentions that notify anyone, no markup.
 */
export function codeBlock(text, language = "") {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

const FROM = { menu: "the menu", popup: "the popup" };

/** What the issue says: a few words for people, and the report for scripts/reports/ to read. */
export function issueBody(report) {
  const fields = report.frames.flatMap((frame) => frame.fields);
  const kinds = fields.map((field) => `${field.focused ? "→ " : ""}${field.kind ?? "nothing"}`);
  const versions = [report.version && `extension ${report.version}`, report.browser, report.os].filter(Boolean);
  const fill = report.lastFill;
  // a backtick could end the code block: JSON has another way to write it
  const json = JSON.stringify(report).replaceAll("`", "\\u0060");
  return [
    [`**${report.problem}**`, ...versions].join(" · "),
    report.withoutPage ? "Sent without the page." : `Fields: ${kinds.slice(0, 20).join(", ") || "none found"}`,
    ...(fill ? [`Last fill: ${fill.what} from ${FROM[fill.from]}, ${fill.result}, ${fill.ago} s before`] : []),
    // the user's words only ever in a code block
    ...(report.note ? ["", "Their note:", "", codeBlock(report.note, "text")] : []),
    "",
    "```json",
    json,
    "```",
  ].join("\n");
}

/** GitHub's labels are at most 50 characters. */
const siteLabel = (host) => `site:${host.slice(-45)}`;

async function file(report, env) {
  const host = report.url ? new URL(report.url).hostname : undefined;
  const body = issueBody(report);
  const issues = `/repos/${env.REPORTS_REPO}/issues`;
  // a private address isn't told: nothing says two of those are the same site
  if (!host) return github(env, "POST", issues, { title: "A private address", body });

  const label = siteLabel(host);
  const open = await github(env, "GET", `${issues}?state=open&per_page=1&labels=${encodeURIComponent(label)}`);
  if (open[0]) return github(env, "POST", `${issues}/${open[0].number}/comments`, { body });
  // (422: there's one by that name already, from a site reported before)
  await github(env, "POST", `/repos/${env.REPORTS_REPO}/labels`, { name: label, color: "ededed" }, [422]);
  return github(env, "POST", issues, { title: host, body, labels: [label] });
}

async function github(env, method, path, body, fine = []) {
  const response = await fetch(`${GITHUB}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.REPORTS_TOKEN}`,
      "User-Agent": "betterpasswords.app",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok && !fine.includes(response.status)) {
    throw new Error(`GitHub answered ${response.status} to ${method} ${path}`);
  }
  return response.json();
}
