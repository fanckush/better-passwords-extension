// Pages with a Cross-Origin-Embedder-Policy (c411.org) block frames that don't allow being embedded,
// ours too unless it's credentialless (see createFrame).

import { words } from "../support/messages.ts";
import { choose, expect, menuFrame, PAIRING_CODE, test } from "./fixtures.ts";

for (const policy of ["credentialless", "require-corp"]) {
  test(`fills on a page whose embedder policy is ${policy}`, async ({ context, siteUrl }) => {
    const page = await context.newPage();
    await page.route("**/login.html", async (route) => {
      const response = await route.fetch();
      const headers = { "cross-origin-embedder-policy": policy, "cross-origin-opener-policy": "same-origin" };
      await route.fulfill({ response, headers: { ...response.headers(), ...headers } });
    });
    await page.goto(`${siteUrl}/login.html`);
    // the policy is in force
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);

    await page.locator("#pass").click();
    const menu = await menuFrame(page);
    await choose(menu, words("menu_unlock_passwords"));
    await menu.getByRole("textbox", { name: words("verification_code_field") }).fill(PAIRING_CODE);
    await choose(menu, "e2e-user");
    await expect(page.locator("#user")).toHaveValue("e2e-user");
    await expect(page.locator("#pass")).toHaveValue("e2e-pass");
  });
}
