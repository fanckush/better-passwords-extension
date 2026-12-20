import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hideBrowserLists } from "../../src/autofill/browser-lists.ts";
import { fieldKind } from "../../src/autofill/fields.ts";
import { deepQueryAll } from "../../src/autofill/shadow.ts";
import { cleanCopy, reportedAddress } from "../../src/report/clean.ts";
import { reportFrame } from "../../src/report/frame.ts";
import { openCopy, readCopy, readField, sameReading } from "../../src/report/replay.ts";

afterEach(() => {
  document.title = "";
  document.body.innerHTML = "";
});

function page(html: string, title = "") {
  document.title = title;
  document.body.innerHTML = html;
  return cleanCopy(document, document.activeElement);
}

describe("a report's copy of a page", () => {
  const pages = join(import.meta.dirname, "../e2e/pages");
  it.each(readdirSync(pages).filter((name) => name.endsWith(".html")))("reads the same as %s", (name) => {
    const html = readFileSync(join(pages, name), "utf8");
    const { controls, html: copy } = page(
      (/<body[^>]*>([\s\S]*)<\/body>/.exec(html)?.[1] ?? html).replace(/<(script|iframe)[\s\S]*?<\/\1>/g, ""),
      /<title>(.*?)<\/title>/.exec(html)?.[1],
    );
    const copied = readCopy(copy);
    expect(copied.size).toBe(controls.length);
    controls.forEach((el, i) => {
      expect(sameReading(readField(el), copied.get(i + 1) ?? {}), `${el.outerHTML} in ${copy}`).toBe(true);
    });
  });

  // every page the detection tests have: a rule that reads something the copy leaves out fails here
  it.each(["fields.test.ts", "card-fields.test.ts", "fill.test.ts"])("reads the same as the pages in %s", (name) => {
    const source = readFileSync(join(import.meta.dirname, name), "utf8");
    const snippets = [...source.matchAll(/`(\s*<[^`$]*)`/g)].map((match) => match[1] as string);
    const different = snippets.filter((html) => {
      const { controls, html: copy } = page(html);
      const copied = readCopy(copy);
      return controls.some((el, i) => !sameReading(readField(el), copied.get(i + 1) ?? {}));
    });
    expect(snippets.length).toBeGreaterThan(10);
    expect(different).toEqual([]);
  });

  it.each([
    ["a sign-in", `<form><input name="login"><input type="password"><button>Sign in</button></form>`],
    ["a sign-up", `<form><input type="email"><input type="password"><button>Create account</button></form>`],
    [
      // 126 Mail's: the first password field is a hidden decoy
      "a hidden decoy",
      `<form><input type="email" name="email"><input type="password" style="display:none"><input type="password" name="password"><a href="/reset">Forgot?</a></form>`,
    ],
    ["a code's boxes", `<h1>Enter your code</h1><div>${`<input maxlength="1">`.repeat(6)}</div>`],
    ["a code told by the page's heading", `<h2>Two-factor authentication</h2><div><input inputmode="numeric"></div>`],
    [
      "a reset link far from the form",
      `<main><form><input type="password"></form></main><footer><p><a href="/account/recover?u=1">Help</a></p></footer>`,
    ],
    [
      "a card form",
      `<form><input name="cardnumber"><select name="m">${Array.from({ length: 12 }, (_, i) => `<option>${i + 1}</option>`).join("")}</select><input name="cvc"></form>`,
    ],
    [
      "a field set apart from its form",
      `<form id="f"><input name="login"><button>Sign in</button></form><p><input type="password" form="f"></p>`,
    ],
    [
      "fields outside any form",
      `<div><div><label>Email<input type="email"></label></div><input type="password"></div>`,
    ],
    [
      "a label around its field's wrappers",
      `<form><label><span>One-time code</span><span><b><input></b></span></label></form>`,
    ],
  ])("reads the same for %s", (_, html) => {
    const { controls, html: copy } = page(html);
    const copied = readCopy(copy);
    expect(controls.map(readField)).toEqual([...copied.values()]);
    expect(controls.some((el) => readField(el).kind)).toBe(true);
  });

  it("reads the same for fields inside components", () => {
    page("");
    const host = document.createElement("text-input");
    host.setAttribute("name", "username");
    host.attachShadow({ mode: "open" }).innerHTML = "<div><input></div>";
    const form = document.createElement("form");
    form.innerHTML = `<input type="password"><button>Log in</button>`;
    form.prepend(host);
    document.body.append(form);
    const copied = readCopy(cleanCopy(document).html);
    expect([...copied.values()].map((reading) => reading.kind)).toEqual(["login", "login"]);
  });

  it("has the page's own autocomplete where we hide the browser's lists", () => {
    page(`<form><input type="email" autocomplete="username webauthn"></form>`);
    const field = document.querySelector("input") as HTMLInputElement;
    hideBrowserLists(field);
    expect(field.getAttribute("autocomplete")).not.toContain("username");
    expect(cleanCopy(document).html).toContain(`autocomplete="username webauthn"`);
  });

  it("keeps to the form the user was in when there's too much for all of them", () => {
    const long = `<form id="long">${`<input name="an-answer-to-a-question" class="a-long-class-name-of-some-kind">`.repeat(400)}</form>`;
    page(`${long}<form id="mine"><input name="login"><input type="password"></form>`);
    const { html, cut, controls } = cleanCopy(document, document.querySelector("#mine input"));
    expect(cut).toBe(true);
    expect(controls.map((el) => el.form?.id)).toEqual(["mine", "mine"]);
    expect(html).not.toContain("an-answer");
  });
});

describe("a report's copy leaves out", () => {
  const SECRET = /hunter2|jane|doe|5551234|4242|s3cr3t/i;

  it("what was typed, and what the page fills in", () => {
    const { html } = page(`<form>
      <input type="email" value="jane@example.org"><input type="password" value="hunter2">
      <input type="hidden" name="csrf" value="s3cr3t"><input type="checkbox" value="jane" checked>
      <textarea name="note">hunter2</textarea><button value="jane">Sign in</button></form>`);
    const email = document.querySelector("input") as HTMLInputElement;
    email.value = "jane.doe@example.org";
    (document.querySelector("textarea") as HTMLTextAreaElement).value = "hunter2";
    expect(html).not.toMatch(SECRET);
    expect(cleanCopy(document).html).not.toMatch(SECRET);
    expect(html).toContain(`type="password"`);
  });

  it("who is signed in, and the accounts to pick from", () => {
    const { html } = page(
      `<p>Signed in as Jane Doe</p><form><p>Hello Jane Doe, good to see you</p>
       <button>Jane Doe <span>jane@example.org</span></button>
       <label for="p">Password for jane@example.org</label><input id="p" type="password">
       <input placeholder="jane@example.org" aria-label="Jane's email jane@example.org"></form>`,
      "jane@example.org - Mail",
    );
    expect(html).not.toMatch(SECRET);
    // that there was an email address there may matter
    expect(html).toContain("<button>name@example.com");
  });

  it("phone numbers, card numbers and account numbers", () => {
    const { html } = page(
      `<form><h2>We sent a code to +1 (555) 1234-567</h2><label>Visa ending in 4242<input type="radio"></label>
       <input name="code" maxlength="6"><input id="account-5551234"></form>`,
    );
    expect(html).not.toMatch(SECRET);
    expect(html).toContain("We sent a code");
  });

  it("the user's own lists, such as saved addresses", () => {
    const { html } = page(
      `<form><select name="address"><option value="jane-home">Jane Doe, 1 Main St</option></select><input type="password"></form>`,
    );
    expect(html).not.toMatch(SECRET);
  });

  it("a verification code's setup: its QR code, its link, and its key however it's grouped", () => {
    const KEY = "JBSWY3DPEHPK3PXP";
    const uri = `otpauth://totp/Example:ada?secret=${KEY}&issuer=Example`;
    const groups = KEY.match(/.{4}/g) as string[];
    const shown = [
      KEY,
      KEY.toLowerCase(),
      groups.join(" "),
      groups.join(" ").toLowerCase(),
      groups.join("-"),
      "ABCDEFGHIJKLMNOP",
    ];
    const { html } = page(`
      <form><h2>Scan the QR code</h2><img src="data:image/png;base64,QRPIXELS" alt="${uri}">
        <svg><title>${uri}</title></svg><a href="${uri}">Open your authenticator app</a>
        ${shown.map((key) => `<h3>Your key: ${key}</h3><label>Or type ${key} <input title="${key}"></label>`).join("")}
        <label>Verification code <input name="otp" autocomplete="one-time-code"></label>
        <button>Verify this code with your app</button></form>`);
    expect(html).not.toContain("otpauth");
    expect(html).not.toContain("QRPIXELS");
    for (const key of shown) expect(html).not.toContain(key);
    for (const group of groups) expect(html.toUpperCase()).not.toContain(group);
    // the words around it stay
    expect(html).toContain("Scan the QR code");
    expect(html).toContain("Verify this code with your app");
  });

  it("queries, fragments, scripts, styles, images and handlers", () => {
    const { html } = page(
      `<form action="/login?session=s3cr3t#jane" onsubmit="hunter2()" data-user="jane" style="color:red">
       <script>const t = "s3cr3t"</script><style>.s3cr3t{}</style><img alt="Jane" src="/jane.png"><!-- s3cr3t -->
       <input type="password" data-user="jane"><a href="/forgot?email=jane%40example.org">Forgot password?</a></form>`,
    );
    expect(html).not.toMatch(SECRET);
    expect(html).toContain(`action="/login"`);
    expect(html).toContain(`href="/forgot"`);
  });

  it("the rest of the page", () => {
    const { html } = page(
      `<nav><a href="/jane">Jane</a><button>Orders of Jane</button></nav><article>Dear Jane Doe</article>
       <form><input type="password"></form>`,
    );
    expect(html).not.toMatch(SECRET);
  });

  it("but still says a query resets a password, as WordPress's does", () => {
    const { html } = page(`<form><input type="password"></form><a href="/wp-login.php?action=lostpassword">?</a>`);
    expect(html).toContain("lostpass");
    expect(readCopy(html).get(1)).toEqual({ kind: "login" });
  });

  it("but tells numbers and random ids apart, so a label still finds its field", () => {
    const id = (n: number) => `f${"0a1b2c3d4e5f".repeat(2)}${n}`;
    const { html } = page(
      `<form><label for="${id(1)}">Verification code</label><input id="${id(1)}">
       <label for="${id(2)}">City</label><input id="${id(2)}"></form>`,
    );
    expect(html).not.toContain("0a1b2c");
    expect([...readCopy(html).values()].map((r) => r.kind)).toEqual(["one-time-code", undefined]);
  });
});

describe("a report's addresses", () => {
  it.each([
    ["https://example.com/login?next=/me#top", "https://example.com/login"],
    ["https://user:pw@example.com/", "https://example.com/"],
    ["https://example.com/u/jane@example.org/4915551234567", "https://example.com/u/name%40example.com/0000000000001"],
    ["https://example.com:8443/a b", "https://example.com:8443/a%20b"],
  ])("%s is reported as %s", (address, reported) => {
    expect(reportedAddress(address)).toBe(reported);
  });

  it.each([
    "http://localhost:3000/login",
    "https://nas.local/login",
    "http://192.168.1.10/",
    "https://203.0.113.7/",
    "https://[2001:db8::1]/",
    "https://intranet/login",
    "https://vault.internal/",
    "file:///Users/jane/login.html",
    "chrome://settings",
    "about:blank",
  ])("%s isn't reported at all", (address) => {
    expect(reportedAddress(address)).toBe("");
  });
});

describe("a frame's report", () => {
  it("says what we take each field for, and which one the user was in", () => {
    page(`<form><input name="login"><input type="password" id="p"><input name="city"><button>Sign in</button></form>`);
    document.getElementById("p")?.focus();
    const { fields, top, cut } = reportFrame();
    expect(fields).toEqual([{ n: 1, kind: "login" }, { n: 2, kind: "login", focused: true }, { n: 3 }]);
    expect(top).toBe(true);
    expect(cut).toBeUndefined();
  });

  it("can be opened again as a page", () => {
    page(`<form><input name="login"><input type="password"></form>`, "Sign in");
    const doc = openCopy(reportFrame().html);
    expect(doc.title).toBe("Sign in");
    expect(deepQueryAll<HTMLInputElement>(doc, "input").map((el) => fieldKind(el))).toEqual(["login", "login"]);
  });
});
