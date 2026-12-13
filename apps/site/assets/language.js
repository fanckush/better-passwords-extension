// On the English home page, offers the page in the visitor's language with a line at the top. Nobody is
// sent there by themselves. It runs before the rest of the page is there, so the line doesn't push the
// page down after it shows. scripts/site-languages.ts leaves this script out of the translated pages.
(() => {
  const OFFERS = {
    ar: { text: "هذه الصفحة متاحة أيضًا بالعربية", close: "إغلاق" },
    de: { text: "Diese Seite gibt es auch auf Deutsch", close: "Schließen" },
    es: { text: "Esta página también está disponible en español", close: "Cerrar" },
    fr: { text: "Cette page existe aussi en français", close: "Fermer" },
    it: { text: "Questa pagina è disponibile anche in italiano", close: "Chiudi" },
    ja: { text: "このページは日本語でもご覧いただけます", close: "閉じる" },
    ko: { text: "이 페이지는 한국어로도 볼 수 있습니다", close: "닫기" },
    nl: { text: "Deze pagina is er ook in het Nederlands", close: "Sluiten" },
    pl: { text: "Ta strona jest też dostępna po polsku", close: "Zamknij" },
    "pt-BR": { text: "Esta página também está disponível em português", close: "Fechar" },
    "zh-Hans": { text: "本页面也有简体中文版", close: "关闭" },
  };
  const pathOf = (code) => `/${code.toLowerCase()}/`;
  const DISMISSED_KEY = "language-offer-dismissed";

  /** The page's language for a browser's one, like "de-AT"; undefined when there's none. */
  function pageLanguage(tag) {
    let locale;
    try {
      locale = new Intl.Locale(tag).maximize();
    } catch {
      return undefined;
    }
    if (locale.language === "en") return "en";
    // the Chinese page is in simplified characters, so it isn't for Taiwan or Hong Kong
    if (locale.language === "zh") return locale.script === "Hans" ? "zh-Hans" : undefined;
    if (locale.language === "pt") return "pt-BR";
    return locale.language in OFFERS ? locale.language : undefined;
  }

  function dismiss() {
    try {
      localStorage.setItem(DISMISSED_KEY, "true");
    } catch {}
  }
  function dismissed() {
    try {
      return localStorage.getItem(DISMISSED_KEY) === "true";
    } catch {
      return false;
    }
  }

  // the visitor's languages come in their order, so someone who puts English first gets no offer
  const code = navigator.languages.map(pageLanguage).find(Boolean);
  if (!code || code === "en" || dismissed()) return;

  // coming from a translated page means they chose English there
  const from = document.referrer.replace(/[?#].*/, "");
  if (Object.keys(OFFERS).some((other) => from === location.origin + pathOf(other))) {
    dismiss();
    return;
  }

  const offer = document.createElement("aside");
  offer.className = "lang-offer";
  offer.lang = code;
  offer.dir = code === "ar" ? "rtl" : "ltr";
  const text = document.createElement("a");
  text.href = pathOf(code);
  text.hreflang = code;
  text.textContent = OFFERS[code].text;
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", OFFERS[code].close);
  close.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  close.addEventListener("click", () => {
    dismiss();
    offer.remove();
  });
  offer.append(text, close);
  document.body.prepend(offer);
})();
