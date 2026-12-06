import { describe, expect, it } from "vitest";
import {
  fold,
  LEXICONS,
  NOT_CODE,
  ONE_TIME_CODE,
  PERSON_NAME,
  SIGN_IN,
  SIGN_UP,
  Words,
} from "../src/autofill/lexicon/index.ts";

describe("fold", () => {
  it.each([
    ["Créer un compte", "creer un compte"],
    ["Passwort zurücksetzen", "passwort zurucksetzen"],
    ["Código de verificação", "codigo de verificacao"],
    ["GİRİŞ YAP", "giris yap"],
    ["Załóż konto", "załoz konto"],
    ["ＬＯＧＩＮ", "login"],
    ["ﾛｸﾞｲﾝ", "ログイン"],
    ["Войти", "войти"],
    ["Учётная запись", "учётная запись"],
    ["로그인", "로그인"],
    ["Đăng nhập", "đang nhap"],
    ["إنشاء حساب", "انشاء حساب"],
    ["كَلِمَة المرور", "كلمه المرور"],
    ["ثبت\u200cنام", "ثبتنام"],
    ["نام کاربری", "نام كاربري"],
    ["סִיסְמָה", "סיסמה"],
  ])("folds %s", (text, folded) => {
    expect(fold(text)).toBe(folded);
  });
});

describe("the lexicons", () => {
  const entries = Object.entries(LEXICONS).flatMap(([language, lexicon]) =>
    Object.entries(lexicon).flatMap(([meaning, list]) =>
      (list as string[]).map((entry) => [`${language} ${meaning}: ${entry}`, entry] as const),
    ),
  );

  it.each(entries)("compiles %s", (_, entry) => {
    expect(() => new Words([entry])).not.toThrow();
  });
});

describe("Words", () => {
  it("takes a space as any spaces, _ or -, or none", () => {
    const words = new Words(["sign up"]);
    for (const text of ["Sign up", "SIGNUP", "sign_up", "sign-up", "sign  up"]) expect(words.test(text)).toBe(true);
  });
});

describe("what pages say", () => {
  it.each(["Anmelden", "Inloggen", "Already registered? Log in", "Registrieren oder anmelden"])(
    "%s signs in",
    (text) => {
      expect(SIGN_IN.test(text)).toBe(true);
    },
  );

  // Arabic's "تسجيل" registers, but "تسجيل الدخول" signs in
  it.each([
    ["تسجيل الدخول", true, false],
    ["تسجيل دخول", true, false],
    ["التسجيل", false, true],
    ["إنشاء حساب", false, true],
  ])("%s signs in: %s, signs up: %s", (text, signIn, signUp) => {
    expect(SIGN_IN.test(text)).toBe(signIn);
    expect(SIGN_UP.test(text)).toBe(signUp);
  });

  // German's and Dutch's word for signing in also signs up
  it.each(["Kostenlos anmelden", "Gratis aanmelden"])("%s signs up, not in", (text) => {
    expect(SIGN_UP.test(text)).toBe(true);
    expect(SIGN_IN.test(text)).toBe(false);
  });

  it.each(["Vorname", "Prénom", "Apellido", "Cognome", "Фамилия", "이름", "氏名", "姓名"])(
    "%s is a person's name",
    (text) => {
      expect(PERSON_NAME.test(text)).toBe(true);
    },
  );

  it.each(["Username", "Nombre de usuario", "Nome utente", "사용자 이름", "Имя пользователя"])(
    "%s is no person's name",
    (text) => {
      expect(PERSON_NAME.test(text)).toBe(false);
    },
  );

  // a captcha says it's a verification code too, and an SMS code mentions the phone
  it.each([
    ["图形验证码", false],
    ["手机验证码", true],
    ["短信验证码", true],
    ["휴대폰 인증번호", true],
    ["휴대폰 번호", false],
    ["電話番号", false],
  ])("%s is a sign-in's code: %s", (text, code) => {
    expect(ONE_TIME_CODE.test(text) && !NOT_CODE.test(text)).toBe(code);
  });
});
