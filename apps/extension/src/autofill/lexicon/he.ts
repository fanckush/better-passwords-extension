import type { Lexicon } from "./index.ts";

/** Hebrew. Points (niqqud) are dropped; email is often "דוא״ל", with gershayim or a quote. */
export const he: Lexicon = {
  username: ["משתמש"],
  email: ["דוא.?ל", "דואר אלקטרוני", "אימייל"],
  password: ["סיסמה", "סיסמא"],
  signUp: ["הרשמה", "הירשם", "הרשם", "(צור|יצירת) חשבון"],
  signIn: ["התחבר", "כניסה", "היכנס"],
  optional: ["אופציונלי", "לא חובה"],
  personName: ["שם (מלא|פרטי|משפחה)"],
  newsletter: ["ניוזלטר", "דיוור"],
  passwordReset: ["שכחת", "איפוס"],
  search: ["חיפוש", "חפש"],
  oneTimeCode: ["קוד (אימות|אבטחה)", "חד פעמי", "אימות דו"],
  maybeCode: ["קוד"],
  notCode: ["כרטיס", "טלפון", "נייד", "מיקוד", "קופון", "הנחה", "מתנה", "הזמנה", "שחזור", "גיבוי"],
  cardNumber: ["מספר (ה)?כרטיס"],
  cardCode: ["קוד אבטחה"],
  cardExpiry: ["תוקף"],
  month: ["חודש"],
  year: ["שנה"],
  cardHolder: ["בעל (ה)?כרטיס", "שם על (ה)?כרטיס"],
  birthDate: ["לידה"],
};
