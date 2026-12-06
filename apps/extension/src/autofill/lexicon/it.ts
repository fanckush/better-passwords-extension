import type { Lexicon } from "./index.ts";

/** Italian. "Nome" alone isn't a person's name: "nome utente" is a username. */
export const it: Lexicon = {
  username: ["utente"],
  email: ["posta elettronica"],
  signUp: ["iscri", "registra", "crea (un )?account"],
  signIn: ["accedi", "(?<![a-z])(accesso|entra)(?![a-z])"],
  optional: ["opzionale", "facoltativ"],
  personName: ["cognome", "nome completo"],
  passwordReset: ["dimenticat", "reimposta"],
  search: ["cerca"],
  oneTimeCode: [
    "codice di (verifica|sicurezza|conferma|accesso)",
    "autenticazione",
    "(due|2) (fattori|passaggi)",
    "monouso",
  ],
  maybeCode: ["(?<![a-z])codice(?![a-z])", "verific"],
  notCode: [
    "carta",
    "telefono",
    "cellulare",
    "sconto",
    "buono",
    "regalo",
    "invito",
    "recupero",
    "(?<![a-z])cap(?![a-z])",
  ],
  cardNumber: ["numero (della |di )?carta"],
  cardCode: ["codice di sicurezza"],
  cardExpiry: ["scadenza", "mm.?/.?aa"],
  month: ["mese"],
  year: ["anno", "(?<![a-z])(aa|aaaa)(?![a-z])"],
  cardHolder: ["titolare", "intestatario"],
  birthDate: ["nascita"],
};
