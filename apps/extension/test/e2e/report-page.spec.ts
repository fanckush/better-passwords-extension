// "Report this page", from a real page to what leaves the browser: every frame's fields, read in the
// page as it is, and nothing typed into them. Only the site's Worker is fake (docs/reports.md).
import { type Envelope, expect, extensionPage, test } from "./fixtures.ts";

const PAGE = "https://shop.example.com/login?session=s3cr3t";
const FRAME = "https://widget.example.net/card";

const page = `<!doctype html><title>Sign in</title>
  <p>Signed in before as Jane Doe</p>
  <form action="/session"><label>Email <input id="user" type="email" name="email" autocomplete="username webauthn"></label>
  <x-password></x-password><button>Sign in</button></form>
  <iframe title="Card" src="${FRAME}"></iframe>
  <script>
    customElements.define("x-password", class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<input id="pass" type="password">'; }
    });
  </script>`;
const frame = `<!doctype html><title>Card</title><form><input id="card" name="cardnumber"><input name="cvc"></form>`;

type Report = {
  url: string;
  frames: { url: string; inactive?: true; html: string; fields: { kind?: string; focused?: true; copy?: object }[] }[];
};

test("sends a page's forms without what was typed into them", async ({ context }) => {
  const sent: string[] = [];
  await context.route("https://shop.example.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: page }),
  );
  await context.route(FRAME, (route) => route.fulfill({ contentType: "text/html", body: frame }));
  await context.route("https://betterpasswords.app/report", (route) => {
    sent.push(route.request().postData() ?? "");
    return route.fulfill({ status: 201, body: "Thank you." });
  });

  const site = await context.newPage();
  await site.goto(PAGE);
  await site.frameLocator("iframe").locator("#card").fill("4111111111111111");
  await site.locator("#pass").fill("hunter2-typed");
  await site.locator("#user").fill("jane.doe@example.org");

  const { page: ours, ask } = await extensionPage(context);
  const tabId = await ours.evaluate(async (url) => {
    type Tabs = { tabs: { query(q: unknown): Promise<{ id: number; url?: string }[]> } };
    const { chrome } = globalThis as unknown as { chrome: Tabs };
    return (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id;
  }, PAGE);
  const request = { type: "report-page", tabId, problem: "wrong-fill", details: { version: "1.2.3" } };
  expect(await ask(request)).toMatchObject({ ok: true } satisfies Partial<Envelope>);

  expect(sent).toHaveLength(1);
  const [body = ""] = sent;
  expect(body).not.toMatch(/jane|doe|hunter2|4111|s3cr3t/i);
  const report = JSON.parse(body) as Report;
  expect(report.url).toBe("https://shop.example.com/login");
  const [top, card] = report.frames;
  expect(top?.fields).toEqual([
    { n: 1, kind: "login", focused: true },
    { n: 2, kind: "login" },
  ]);
  // the page's own, not our "off" (see browser-lists.ts)
  expect(top?.html).toContain("username webauthn");
  expect(card).toMatchObject({ url: FRAME, inactive: true });
  expect(card?.fields.map((field) => field.kind)).toEqual(["card", "card"]);
});

test("says so when the report didn't arrive", async ({ context, siteUrl }) => {
  await context.route("https://betterpasswords.app/report", (route) => route.fulfill({ status: 502, body: "No." }));
  const site = await context.newPage();
  await site.goto(`${siteUrl}/login.html`);
  const { page: ours, ask } = await extensionPage(context);
  const tabId = await ours.evaluate(async () => {
    type Tabs = { tabs: { query(q: unknown): Promise<{ id: number; url?: string }[]> } };
    const { chrome } = globalThis as unknown as { chrome: Tabs };
    return (await chrome.tabs.query({})).find((tab) => tab.url?.endsWith("/login.html"))?.id;
  });
  const reply = await ask({ type: "report-page", tabId, problem: "covered", details: {} });
  expect(reply.ok).toBe(false);
});
