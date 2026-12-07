# Testing

A test is worth having if it fails when something a user or an attacker would notice breaks, and passes through every change nobody would notice. A test that breaks on a deliberate change (new wording, a new shade, code moved around) costs time and makes people afraid to touch the code. Delete it or loosen it rather than updating it by reflex.

Coverage isn't measured. A line can be run without anything checking what it did, so the number says little.

## What to test

- **Decisions the extension makes on someone else's page.** Is this a sign-in or a sign-up, which field gets the username, is this a code field? These break in ways nobody notices until a site goes wrong. Test them with the page's own HTML, and name the site in a comment (`// XING's: marked as an email, but named for the account`). `test/unit/fields.test.ts`, `fill.test.ts` and `languages.test.ts` are the model.
- **Security promises.** A password never goes to another origin, a hidden or covered menu never fills, and a page can't read a code or a password through our messages. Pair each refusal with a test showing the same steps succeed when nothing is wrong. Otherwise a click that misses, or a message the background can't read, passes the refusal test too (see `test/e2e/clickjacking.spec.ts`).
- **Contracts with things we don't control:** Apple's helper (`packages/protocol`), Bitwarden's API, the companion app's messages, the browsers' quirks. Write down what the other side really does, with the version or issue that showed it.
- **Every bug fixed.** A test that fails without the fix, named after what the user saw.

## What not to test

- **Values restated.** A test that copies a default, a constant or a list from the code only says the code is what it is. Pin a value only when changing it would be a bug, and say why in the test's name ("locks with the PC on Windows, where Apple's helper never asks before filling").
- **Wording and looks.** Find text by its message (`words("menu_unlock_passwords")` from `test/support/messages.ts`), never by the English. Check what a colour or size does (dark on light, inside the field), not the number that does it.
- **How it's done.** Go through the module's exported functions and the classes others use, not the steps inside them. If a refactor that changes no behaviour breaks a test, the test was checking the wrong thing.
- **The browser or the libraries.** Trust that `URL` parses and that Playwright clicks.

## Which kind of test

Use the cheapest kind that can see the behaviour. Each kind has its own folder in each part of the repo (`apps/extension`, `packages/*`, `scripts`), so a test says what it is by where it sits, and whoever copies one copies the right kind. `bun scripts/test-layout.ts` (in `bun run lint`, the commit hook and CI) fails on a test anywhere else, and on a unit test that loads a page.

| Kind | Where | What it may use | Use it for |
| --- | --- | --- | --- |
| Unit | `test/unit/*.test.ts` (Vitest, happy-dom) | One module (or a few working together), with fakes for what's outside: `MemoryAccount`, `FakeHelper`. Never a page from `entrypoints/`. | Nearly everything: field rules, filling, the protocol, crypto, accounts, saving, every decision the background makes (`src/background/`: what a field's menu offers, when a sent form is saved, who may ask what), and every decision a page makes (`src/popup/`, `src/setup/`, `src/menu/`: which screen, which rows, what's left for what's typed). |
| Integration | `apps/extension/test/integration/*.test.ts` (Vitest, happy-dom) | A whole page of ours (`entrypoints/<page>/main.ts`) as it is, against a fake background (`test/support/page.ts`). | That a page draws what its decisions say and asks the background for it: the popup (unlock, Touch ID, search, settings), the setup page, the inline menu (fed what the field's typed as our content script sends it). Not layout, focus or the top layer: happy-dom has none. |
| End-to-end | `apps/extension/test/e2e/*.spec.ts` (Playwright: Chromium, the built extension, the fake helper) | Everything real but Apple's helper and the servers. | A flow someone goes through from start to end, the boundaries between page, menu, popup and background, and what only a browser does (frames, focus, the top layer, the browser's own lists). |
| Real-browser unit | `apps/extension/test/e2e/visibility.spec.ts` (Playwright, plain page) | One module, in a plain page. | What happy-dom can't do: layout, computed styles, the top layer. No extension needed. |
| Swift | `apps/companion/Tests` | | The companion app, chiefly where each browser keeps its native messaging hosts. (Swift's own layout: the check leaves it alone.) |

`bun run test` runs every Vitest project; `bun run test:unit` and `bun run test:integration` one kind (projects are named `<part>:<kind>`, such as `extension:unit`). `bun run test:e2e` builds the extension and runs Playwright. Helpers every kind shares stay in `test/support/`.

The background's logic lives in modules under `src/background/`, each fed the browser's events as plain calls, so its unit tests can send them in any order, the awkward ones on purpose (the next page loading before the settings are read). `entrypoints/background.ts` only wires those modules to the browser; if a decision there needs a test, it belongs in a module first. The pages work the same way: `entrypoints/<page>/main.ts` draws, `src/<page>/` decides.

An e2e test costs about 2.5 s locally and about 4 s on CI (where the suite runs, only when the extension changes, in 3 shards of 3 workers on Linux, and its `@mac` tests on one Mac), and every wait in it is a chance to race. Use one for each flow, not for each variation of it: the variations (ten kinds of sign-up form, five ways to hide a menu) belong in a unit test that the flow test then trusts. Before writing an e2e test, ask which bug it would catch that no unit or integration test could. If the only answer is "the wiring", an existing flow test probably goes through that wiring already.

Before writing a fake, look for one we already have: `FakeHelper` and `MemoryTransport` (Apple's helper), `MemoryAccount` (any provider), `@app/fake-bitwarden`, and the fake iCloud in `test/unit/hide-my-email.test.ts`, the fake background in `test/support/page.ts`. Use `vi.fn()` and `vi.stubGlobal` only for browser APIs. A test that only checks which function was called with which arguments checks the code against itself.

On CI, e2e tests run on Linux, where runners are plentiful; the fake helper and Chromium work the same there. A test of what the extension does only on a Mac (Apple's setup, the companion app and what it offers: Touch ID, the contact card's emails, Bitwarden's "How should it unlock?") is tagged `@mac` (`test("…", { tag: "@mac" }, …)`, or on its `describe`) and runs on one macOS runner. Locally everything runs; `--grep @mac` or `--grep-invert @mac` picks one side.

## Writing one

- Name it for the behaviour, so `describe` and `it` read as a sentence: "Accounts › won't fill from an account locked since it was listed".
- One test can check several things about one behaviour. Use `it.each` for cases of a rule (field corpora), and `test.step` for one page measured several ways (`test/e2e/passkey-list.spec.ts`).
- In e2e tests, find elements by role, label and message (`getByRole("button", { name: words("open_account", { account }) })`). Use ids only on the test pages in `test/e2e/pages`, never CSS classes of our own UI.
- Don't sleep in a test, except to show that something *doesn't* happen, and then say what it waits for. The menu's 300 ms click guard is already handled by `menuFrame` and `choose` in `test/e2e/fixtures.ts`.
- A test that fails only on CI has found a race. Reproduce it with `bunx playwright test <spec>:<line> --repeat-each=16 --workers=16` and fix the race instead of adding a retry.

## When a test fails after your change

Ask which bug it caught. If it caught one, fix the code. If the behaviour changed on purpose, change the test to the new behaviour. If it caught nothing (it pinned a wording, a number or an internal step), delete it or rewrite it as described above. Don't leave it more precise than the behaviour it guards.
