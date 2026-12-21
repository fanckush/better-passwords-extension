# Store screenshots and promotional tiles

Each image says one thing and shows it happening in the real menu, large enough to read in a store's thumbnail. The menus are rendered and operated by the built extension, on a made-up website, with a fake Apple helper, Mac app, iCloud and Bitwarden server. The headline beside the menu is part of the demo page. No real account or password is used.

| Image | Headline | Firefox caption |
|---|---|---|
| [01](images/store/en/01-sign-in.png) | iCloud Passwords, but better. | Click a login field and pick your account. |
| [02](images/store/en/02-touch-id.png) | Touch ID instead of six-digit codes. | Unlock with Touch ID on a Mac, with the free Better Passwords app. |
| [03](images/store/en/03-strong-password.png) | Strong passwords when you sign up. | Get a strong password when you sign up. |
| [04](images/store/en/04-hide-my-email.png) | Hide My Email, right in the form. | Use Hide My Email in sign-up forms. Needs iCloud+. |
| [05](images/store/en/05-apple-and-bitwarden.png) | Apple Passwords and Bitwarden in one menu. | See your Apple Passwords and Bitwarden logins in one menu. |
| [06](images/store/en/06-verification-codes.png) | Verification codes, filled for you. | Fill the verification codes you keep in your password manager. |
| [07](images/store/en/07-minimal-mode.png) | A menu that waits for your click. | In Minimal mode, the menu opens from a small icon in the field. |

There's a folder of screenshots for each language the extension speaks, named like its messages (`_locales`): `images/store/en`, `images/store/de` and so on.

- **Chrome** takes at most five screenshots, and a set for each language: 01 to 05, in that order. Pick the language at the top of the store listing page, then add its description and its screenshots.
- **Chrome's promo tiles** are the same for every language: the [small one](images/store/small-promo-tile.png) (440×280) and the [marquee](images/store/marquee-promo-tile.png) (1400×560).
- **Firefox** shows the same images to everyone, so it gets all seven English ones, with the captions. 06 and 07 exist only in English.

The screenshots are 1280×800, and no image has an alpha channel, as Chrome requires. Chrome's API can't change listing images or the description, so they go in by hand in its dashboard, and the change is reviewed. Firefox's API can do both, but the release workflow doesn't.

[signin-demo.webm](videos/store/signin-demo.webm) is a recording in the listing's old look. No store shows it.

## Recreate the images

On macOS with Helium installed:

```sh
bun run --filter @app/extension capture:store
```

To use another Chromium browser, set `STORE_MEDIA_BROWSER_EXECUTABLE` to its executable's absolute path. The capture uses a fresh temporary profile and removes it afterwards. It never opens your own browser profile.

The same command takes the README's picture (`docs/images/screenshot-light.png` and `-dark.png`), with the browser's real toolbar popup next to the menu. Its page is `apps/extension/media/readme.html`.

The scenes, their headlines and the layout are in `apps/extension/media/demo.html`, and their translations in `apps/extension/media/l10n`. A new language needs a file there. `apps/extension/media/capture.spec.ts` opens the menus and takes the pictures. For one language, build the extension, then run `bunx playwright test --config media.config.ts -g "in de"` from `apps/extension`.
