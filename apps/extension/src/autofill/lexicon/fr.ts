import type { Lexicon } from "./index.ts";

/** French. */
export const fr: Lexicon = {
  username: ["identifiant", "utilisateur"],
  email: ["courriel", "adresse electronique"],
  password: ["mot de passe"],
  signUp: ["inscri", "creer (un |mon |votre )?compte"],
  signIn: ["connexion", "se connecter", "s['’]identifier", "identifiez"],
  optional: ["facultati", "optionnel"],
  personName: ["prenom", "nom de famille"],
  newsletter: ["abonn", "lettre d['’]information"],
  passwordReset: ["oubli", "reinitialiser"],
  search: ["recherch"],
  oneTimeCode: [
    "code de (verification|securite|confirmation)",
    "authentification",
    "usage unique",
    "(deux|2) (etapes|facteurs)",
  ],
  maybeCode: ["verifi"],
  notCode: ["carte", "telephone", "portable", "reduction", "cadeau", "parrain", "recuperation", "secours"],
  cardNumber: ["numero.{0,6}carte"],
  cardCode: ["cryptogramme", "code de securite"],
  cardExpiry: ["expiration", "validite", "mm.?/.?aa"],
  month: ["mois"],
  year: ["annee", "(?<![a-z])(aa|aaaa)(?![a-z])"],
  cardHolder: ["titulaire"],
  birthDate: ["naissance"],
};
