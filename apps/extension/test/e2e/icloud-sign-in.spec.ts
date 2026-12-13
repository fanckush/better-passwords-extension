import type { BrowserContext, Page } from "@playwright/test";
import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, setSettings, test } from "./fixtures.ts";

// Signing in to iCloud from the menu, so that it lasts (docs/architecture.md, "Hide My Email"): the
// tip in the menu, and the hint in Apple's own sign-in form, in the tab the menu opened only. Apple's
// form is a copy with its ids, at its real address.

const HINT = "better-passwords-hint";
const FORM = "https://idmsa.apple.com/appleauth/auth/authorize/signin";

// a tab the extension opens starts loading before context.route sees it: never the real icloud.com
test.use({ browserArgs: ["--host-resolver-rules=MAP *.icloud.com ~NOTFOUND, MAP idmsa.apple.com ~NOTFOUND"] });

/** icloud.com signed out, with Apple's form: an email and a passkey first, then the password. */
async function signedOutICloud(context: BrowserContext) {
  await context.route(/https:\/\/setup\.icloud\.com\//, (route) =>
    route.fulfill({
      status: 421,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: "Missing X-APPLE-WEBAUTH-TOKEN cookie" }),
    }),
  );
  const html = (body: string) => ({ contentType: "text/html", body: `<!doctype html>${body}` });
  await context.route("https://www.icloud.com/", (route) =>
    route.fulfill(html(`<iframe id="form" src="${FORM}" style="width:640px;height:350px;border:0"></iframe>`)),
  );
  await context.route(FORM, (route) =>
    route.fulfill(
      html(`<style>body { margin: 5px 90px } input[type=text] { width: 460px; height: 56px; box-sizing: border-box }</style>
        <input id="account_name_text_field" type="text">
        <div id="step"><button id="sign-in">Continue</button><button id="swp">Sign in with Passkey</button></div>
        <script>
          document.querySelector("#sign-in").onclick = () => {
            document.querySelector("#step").innerHTML =
              '<input id="remember-me" type="checkbox"><label for="remember-me">Keep me signed in</label>';
          };
        </script>`),
    ),
  );
}

async function openFromMenu(context: BrowserContext, siteUrl: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${siteUrl}/signup.html`);
  await page.locator("#email").click();
  const menu = await menuFrame(page);
  await expect(menu.getByText(words("menu_hme_keep_tip"))).toBeVisible();
  const opened = context.waitForEvent("page");
  await choose(menu, words("menu_hme_sign_in"));
  const icloud = await opened;
  // in the same tab, now from the copy
  await expect.poll(() => icloud.goto("https://www.icloud.com/").then(Boolean, () => false)).toBe(true);
  return icloud;
}

test("points out the sign-in that lasts: the email, then the box, until it's ticked", async ({ context, siteUrl }) => {
  await signedOutICloud(context);
  await setSettings(context, { hideMyEmail: true });
  const icloud = await openFromMenu(context, siteUrl);
  const form = icloud.frameLocator("#form");
  const hint = form.locator(HINT);
  const under = async (id: string) => {
    const [at, target] = [await hint.boundingBox(), await form.locator(id).boundingBox()];
    return at && target ? at.y - (target.y + target.height) : undefined;
  };

  await expect(hint).toBeVisible();
  expect(await under("#account_name_text_field")).toBeCloseTo(11, 0);

  await form.locator("#sign-in").click();
  await expect.poll(() => under("#remember-me")).toBeCloseTo(11, 0);
  // a hint, not a click of ours
  await expect(form.locator("#remember-me")).not.toBeChecked();

  await form.locator("#remember-me").check();
  await expect(hint).toHaveCount(0);
});

test("shows nothing in a tab the user opened", async ({ context, siteUrl }) => {
  await signedOutICloud(context);
  await setSettings(context, { hideMyEmail: true });
  const own = await context.newPage();
  await own.goto("https://www.icloud.com/");
  // by the time the menu's own tab shows it, this one would too
  const icloud = await openFromMenu(context, siteUrl);
  await expect(icloud.frameLocator("#form").locator(HINT)).toBeVisible();
  await expect(own.frameLocator("#form").locator(HINT)).toHaveCount(0);
});
