// POST /report: "Report this page" in the extension (docs/reports.md). Each report becomes an issue
// in a private GitHub repository, one issue per site; a site's later reports are comments on it. Those
// about having to unlock too often share one of their own, whatever site their sender was on.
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

const PROBLEMS = [
  "no-suggestions",
  "wrong-suggestions",
  "wrong-fill",
  "no-fill",
  "covered",
  "not-saved",
  "unlock",
  "other",
];
/** The user's own words (MAX_NOTE in the extension's src/report/types.ts). */
const MAX_NOTE = 1_000;
const FILLED = ["login", "password", "email", "code", "card"];
const FILL_RESULTS = ["filled", "menu-hidden", "no-fields", "origin-mismatch", "needs-password", "error", "other"];
const KINDS = ["login", "new-password", "email", "one-time-code", "card"];
// The words for what the extension did (src/report/types.ts there says what they mean): one we don't
// know, from a version newer than this, is left out
const HIDDEN_REASONS = ["menu-gone", "style", "size", "off-screen", "top-layer", "covered", "too-soon"];
const AFTER_FILL = ["kept", "cleared", "changed", "gone"];
const MENU_RESULTS = [
  "opened",
  "empty",
  "nothing-saved",
  "never-drew",
  "setting-off",
  "has-text",
  "dismissed",
  "browser-list",
  "no-codes",
  "no-cards",
  "no-account",
  "insecure",
  "moved-on",
  "click-ignored",
];
const MENU_OFFERS = ["logins", "generate", "email", "codes", "cards", "locked", "setup"];
const PASSKEY_RESULTS = [
  "in-menu",
  "asked",
  "used",
  "saved",
  "dismissed",
  "user-elsewhere",
  "none",
  "not-ours",
  "ended-by-page",
  "error",
];
const MAX_EVENTS = 12;
const PROVIDERS = ["apple", "bitwarden", "strongbox"];
const SESSION_ENDS = [
  "user",
  "screen-lock",
  "update",
  "itself",
  "helper-quit",
  "helper-locked",
  "browser-restart",
  "worker-stopped",
];
const LASTED = ["minutes", "hours", "days"];
const MAX_SESSIONS = 20;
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
  if (Object.keys(fill).length < 4) return undefined;
  return only({
    ...fill,
    why: fill.result === "menu-hidden" ? one(value.why, HIDDEN_REASONS) : undefined,
    after: fill.result === "filled" ? one(value.after, AFTER_FILL) : undefined,
  });
}

function event(value) {
  const ago = whole(value.ago, 3_600);
  if (ago === undefined) return undefined;
  if (value.what === "passkey") {
    const result = one(value.result, PASSKEY_RESULTS);
    return result && { ago, what: "passkey", result };
  }
  const [kind, result] = [one(value.kind, KINDS), one(value.result, MENU_RESULTS)];
  if (value.what !== "menu" || !kind || !result) return undefined;
  return only({ ago, what: "menu", kind, result, offered: one(value.offered, MENU_OFFERS) });
}

function session(value) {
  const [provider, why, lasted] = [
    one(value.provider, PROVIDERS),
    one(value.why, SESSION_ENDS),
    one(value.lasted, LASTED),
  ];
  return provider && why && lasted ? only({ provider, why, lasted, ago: whole(value.ago, 24 * 8) }) : undefined;
}

/** The ones in `value` that `check` takes, the newest `max`; undefined if there are none. */
function known(value, max, check) {
  const found = list(value, 100).map(check).filter(Boolean).slice(-max);
  return found.length > 0 ? found : undefined;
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
  // having to unlock isn't about a page: whatever came of one stays out
  const unlocking = sent.problem === "unlock";
  const withoutPage = unlocking || sent.withoutPage === true;
  return only({
    format: 1,
    problem: sent.problem,
    url: unlocking ? "" : pageAddress(sent.url),
    version: version(sent.version),
    browser: version(sent.browser),
    os: version(sent.os),
    suggestions: one(sent.suggestions, ["on", "icon", "off"]),
    unlocked: typeof sent.unlocked === "boolean" ? sent.unlocked : undefined,
    frames: withoutPage ? [] : list(sent.frames, MAX_FRAMES).map(checkedFrame),
    withoutPage: yes(withoutPage),
    note: note(sent.note),
    lastFill: lastFill(sent.lastFill),
    events: known(sent.events, MAX_EVENTS, event),
    sessions: known(sent.sessions, MAX_SESSIONS, session),
    again: yes(sent.again),
    askable: yes(sent.askable),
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

const eventText = (event) =>
  event.what === "passkey"
    ? `passkey ${event.result}`
    : `${event.kind} menu ${event.result}${event.offered ? ` (${event.offered})` : ""}`;
const sessionText = ({ provider, why, lasted, ago }) =>
  `${provider} ${why} after ${lasted}${ago === undefined ? "" : `, ${ago} h ago`}`;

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
    ...(fill
      ? [
          `Last fill: ${fill.what} from ${FROM[fill.from]}, ${[fill.result, fill.why ?? fill.after].filter(Boolean).join(" ")}, ${fill.ago} s before`,
        ]
      : []),
    ...(report.events ? [`Before: ${report.events.map((of) => `${eventText(of)}, ${of.ago} s`).join("; ")}`] : []),
    ...(report.sessions ? [`Sessions: ${report.sessions.map(sessionText).join("; ")}`] : []),
    ...(report.again ? ["Reported again."] : []),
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

/** How an issue ended, as scripts/reports/inbox.ts labels it. */
const UNANSWERED = ["asked", "can't reproduce"];
const NOT_OURS = "not ours";

/**
 * Which of a site's issues, the newest first, a report joins, if any: its open one; else the last one,
 * if we couldn't reproduce it, which opens again; or if only someone else can fix that problem, where
 * it stays closed.
 */
function joins(issues, report) {
  const open = issues.find((issue) => issue.state === "open");
  if (open) return { issue: open };
  const [last] = issues;
  const labels = (last?.labels ?? []).map((of) => of.name);
  if (UNANSWERED.some((name) => labels.includes(name))) return { issue: last, reopen: true };
  const same = last?.body?.startsWith(`**${report.problem}**`);
  return labels.includes(NOT_OURS) && same ? { issue: last } : {};
}

async function file(report, env) {
  const unlocking = report.problem === "unlock";
  const title = unlocking ? "Unlocking too often" : report.url ? new URL(report.url).hostname : undefined;
  const body = issueBody(report);
  const issues = `/repos/${env.REPORTS_REPO}/issues`;
  // a private address isn't told: nothing says two of those are the same site
  if (!title) return github(env, "POST", issues, { title: "A private address", body });

  const label = unlocking ? "app:unlock" : siteLabel(title);
  const before = await github(env, "GET", `${issues}?state=all&per_page=20&labels=${encodeURIComponent(label)}`);
  const { issue, reopen } = joins(before, report);
  // (with its other labels gone, the daily run looks at it anew)
  if (reopen) await github(env, "PATCH", `${issues}/${issue.number}`, { state: "open", labels: [label] });
  if (issue) return github(env, "POST", `${issues}/${issue.number}/comments`, { body });
  // (422: there's one by that name already, from a site reported before)
  await github(env, "POST", `/repos/${env.REPORTS_REPO}/labels`, { name: label, color: "ededed" }, [422]);
  return github(env, "POST", issues, { title, body, labels: [label] });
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
