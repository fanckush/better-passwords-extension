import type { Lexicon } from "./index.ts";

/** Dutch. "Aanmelden" both signs in and signs up; it counts as signing in unless it's "gratis aanmelden". */
export const nl: Lexicon = {
  username: ["gebruiker"],
  password: ["wachtwoord"],
  signUp: ["account aanmaken", "maak (een )?account", "gratis aanmelden"],
  signIn: ["inloggen", "aanmelden"],
  optional: ["optioneel"],
  personName: ["voornaam", "achternaam"],
  newsletter: ["nieuwsbrief", "abonneer"],
  passwordReset: ["vergeten", "opnieuw instellen"],
  search: ["zoek"],
  oneTimeCode: [
    "verificatiecode",
    "beveiligingscode",
    "bevestigingscode",
    "authenticatie",
    "eenmalig",
    "tweestaps",
    "twee stappen",
  ],
  maybeCode: ["verifi", "bevestig"],
  notCode: ["kaart", "telefoon", "mobiel", "korting", "cadeau", "uitnodig", "herstel"],
  cardNumber: ["kaartnummer"],
  cardCode: ["beveiligingscode"],
  cardExpiry: ["vervaldatum", "geldig tot"],
  month: ["maand"],
  year: ["jaar"],
  cardHolder: ["kaarthouder", "naam op (de )?kaart"],
  birthDate: ["geboorte"],
};
