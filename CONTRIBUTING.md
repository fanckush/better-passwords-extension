# Contributing

Thanks for helping! This page gets you from clone to a tested change.

## Setup

You need [Bun](https://bun.sh) 1.3 or later. A Mac is only needed for live testing against Apple's helper and for the companion app (Xcode 16 or later); everything else runs anywhere.

```sh
bun install          # also installs the git hooks (lefthook): Biome and the test layout on commit, typecheck + unit and integration tests on push
bun run check        # lint + typecheck + unit and integration tests
bun run build        # Chromium + Firefox packages into apps/extension/.output
bun run test:e2e     # Playwright: real Chromium + the fake helper (run `bunx playwright install chromium` once)
```

## Repository layout

| Path | Contents |
|---|---|
| `apps/extension` | The WXT extension: `entrypoints/` (background, popup), `src/` (session, fill, config) |
| `packages/protocol` | The helper protocol: SRP pairing, encrypted channel, queries |
| `apps/companion` | The optional Touch ID companion app (Swift; `swift test`, `scripts/bundle.sh`) |
| `packages/fake-helper` | Test doubles of Apple's helper and of the companion's host |
| `scripts/setup-mac.sh` | One-time browser setup |
| `docs/` | Architecture, protocol, threat model, releasing |

The UI uses no framework: plain TypeScript and DOM via the small `h()` helper in `apps/extension/src/ui/h.ts`. Please keep it that way.

## The extension in your language

What the extension says is in `apps/extension/public/_locales/en/messages.json`, one message per line of copy. A translation is the same file in a folder named for its language (`de`, `pt_BR`) with the `locale` message set to that name. Keep each message's placeholders as they are (`$SITE$` and its `content`), and use Apple's own names where Apple has them (Passwords, Hide My Email). Counted messages need the plural forms your language has (`_one`, `_few`, `_many`, `_other`…). `bun run test` checks a translation against English. See [The extension's own words](docs/architecture.md#the-extensions-own-words).

## Pages in other languages

If the extension misreads a page in your language (no menu on a sign-in, a sign-in taken for a sign-up), the words it's missing go in `apps/extension/src/autofill/lexicon/`, in your language's file (or a new one, added to `LEXICONS`). Write them as pages do (they're matched without case or accents), and add the page's wording to `apps/extension/test/unit/languages.test.ts`. See [Pages in other languages](docs/architecture.md#pages-in-other-languages).

## Trying a change against the real helper

Use a throwaway browser profile, so your everyday profile and Apple's extension stay untouched:

```sh
bun run build
PROFILE=$(mktemp -d)
scripts/setup-mac.sh --user-data-dir "$PROFILE"
open -na "Google Chrome" --args --user-data-dir="$PROFILE" \
  --load-extension="$PWD/apps/extension/.output/chrome-mv3"
```

Use a **new profile directory after every rebuild**, or reload the extension on its extensions page. Relaunching an existing profile can keep running the previous build's background worker, which talks past the new content scripts and fails silently.

Chrome 137+ ignores `--load-extension`. Either load the folder from `chrome://extensions` (Developer mode → Load unpacked), or use Chromium, Helium or another Chromium build.

**Never** paste real passwords, pairing codes, or screenshots showing them into issues, PRs or logs.

## Commits and pull requests

- Commits follow [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `docs:`, …). A git hook checks this, and the type decides the next release (see [docs/release.md](docs/release.md)).
- Keep PRs focused. A behaviour change, and every bug fix, comes with a test; see [Testing](docs/testing.md) for which kind, where each kind goes (`test/unit`, `test/integration`, `test/e2e`) and what not to test.
- Changes to pairing, encryption, filling or the setup script get extra review. Say so in the PR description.
- PRs are squash-merged under their title, so the title is a Conventional Commit too; CI checks it.

## CI

`.github/workflows/ci.yml` runs only what a change can affect: a docs change runs nothing, a companion change skips the extension's e2e tests, and an extension change skips the Swift build. The e2e tests run on Linux in three shards, and those tagged `@mac` (what only a Mac offers, see [Testing](docs/testing.md)) on one macOS runner. The job named **CI** passes when everything that ran passed; it's the one to require. Workflow changes also go through [actionlint](https://github.com/rhysd/actionlint) and [zizmor](https://docs.zizmor.sh).

By contributing, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md) and license your work under the [MIT License](LICENSE).
