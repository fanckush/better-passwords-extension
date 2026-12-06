// The browser's i18n API, as unit tests see it: the English messages (public/_locales/en), filled in
// as browsers do. Loaded before every test file (vitest.config.ts), so code that says something
// reads the same English the extension shows.

import { getMessage } from "./messages.ts";

const i18n = { getMessage, getUILanguage: () => "en" };
const existing = (globalThis as { browser?: Record<string, unknown> }).browser;
(globalThis as { browser?: unknown }).browser = { ...existing, i18n };
