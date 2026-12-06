import type { Lexicon } from "./index.ts";

/**
 * Turkish. Dotless "ı" is a letter of its own, and uppercase text loses it ("KAYIT" folds to
 * "kayit"): entries take both, as "[ıi]".
 */
export const tr: Lexicon = {
  username: ["kullan[ıi]c[ıi]"],
  email: ["e-?posta"],
  password: ["sifre", "parola"],
  signUp: ["kay[ıi]t ol", "kaydol", "uye ol", "hesap olustur"],
  signIn: ["giris yap", "(?<![a-z])giris(?![a-z])", "oturum ac"],
  optional: ["istege bagl[ıi]"],
  personName: ["soyad"],
  newsletter: ["bulten", "abone"],
  passwordReset: ["unuttu"],
  search: ["arama", "(?<![a-z])ara(?![a-z])"],
  oneTimeCode: ["dogrulama", "guvenlik kodu", "onay kodu", "tek kullan[ıi]ml[ıi]k", "iki ad[ıi]ml[ıi]", "iki faktor"],
  maybeCode: ["(?<![a-z])kod(?![a-z])", "dogrula"],
  notCode: [
    "(?<![a-z])kart",
    "telefon",
    "(?<![a-z])cep(?![a-z])",
    "indirim",
    "kupon",
    "hediye",
    "davet",
    "kurtarma",
    "posta kodu",
    "yedek",
  ],
  cardNumber: ["kart numaras"],
  cardCode: ["guvenlik kodu"],
  cardExpiry: ["son kullanma"],
  month: ["(?<![a-z])ay(?![a-z])"],
  year: ["(?<![a-z])y[ıi]l(?![a-z])"],
  cardHolder: ["kart sahibi"],
  birthDate: ["dogum"],
};
