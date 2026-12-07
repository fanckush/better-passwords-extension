// The same pages in every language the lexicon knows: each language's own wording, and nothing in
// the markup to tell (no autocomplete, no English names), so only the words decide.

import { describe, expect, it } from "vitest";
import { cardPart } from "../../src/autofill/card-fields.ts";
import { fieldKind, isUnsurePasswordField, maySignIn } from "../../src/autofill/fields.ts";

interface Page {
  signIn: string;
  signUp: string;
  username: string;
  code: string;
  reset: string;
  search: string;
  cardNumber: string;
  expiry: string;
  cardCode: string;
  holder: string;
}

const PAGES: Record<string, Page> = {
  en: {
    signIn: "Sign in",
    signUp: "Create account",
    username: "Username",
    code: "Verification code",
    reset: "Forgot password?",
    search: "Search",
    cardNumber: "Card number",
    expiry: "Expiration date",
    cardCode: "Security code",
    holder: "Name on card",
  },
  de: {
    signIn: "Anmelden",
    signUp: "Konto erstellen",
    username: "Benutzername",
    code: "Bestätigungscode",
    reset: "Passwort vergessen?",
    search: "Suchen",
    cardNumber: "Kartennummer",
    expiry: "Ablaufdatum",
    cardCode: "Prüfnummer",
    holder: "Karteninhaber",
  },
  fr: {
    signIn: "Se connecter",
    signUp: "Créer un compte",
    username: "Identifiant",
    code: "Code de vérification",
    reset: "Mot de passe oublié ?",
    search: "Rechercher",
    cardNumber: "Numéro de carte",
    expiry: "Date d'expiration",
    cardCode: "Cryptogramme visuel",
    holder: "Titulaire de la carte",
  },
  es: {
    signIn: "Iniciar sesión",
    signUp: "Crear cuenta",
    username: "Nombre de usuario",
    code: "Código de verificación",
    reset: "¿Olvidaste tu contraseña?",
    search: "Buscar",
    cardNumber: "Número de tarjeta",
    expiry: "Fecha de vencimiento",
    cardCode: "Código de seguridad",
    holder: "Titular de la tarjeta",
  },
  it: {
    signIn: "Accedi",
    signUp: "Crea un account",
    username: "Nome utente",
    code: "Codice di verifica",
    reset: "Password dimenticata?",
    search: "Cerca",
    cardNumber: "Numero della carta",
    expiry: "Data di scadenza",
    cardCode: "Codice di sicurezza",
    holder: "Titolare della carta",
  },
  pt: {
    signIn: "Entrar",
    signUp: "Criar conta",
    username: "Usuário",
    code: "Código de verificação",
    reset: "Esqueceu a senha?",
    search: "Pesquisar",
    cardNumber: "Número do cartão",
    expiry: "Data de validade",
    cardCode: "Código de segurança",
    holder: "Nome no cartão",
  },
  nl: {
    signIn: "Inloggen",
    signUp: "Account aanmaken",
    username: "Gebruikersnaam",
    code: "Verificatiecode",
    reset: "Wachtwoord vergeten?",
    search: "Zoeken",
    cardNumber: "Kaartnummer",
    expiry: "Vervaldatum",
    cardCode: "Beveiligingscode",
    holder: "Naam op kaart",
  },
  pl: {
    signIn: "Zaloguj się",
    signUp: "Załóż konto",
    username: "Nazwa użytkownika",
    code: "Kod weryfikacyjny",
    reset: "Nie pamiętasz hasła?",
    search: "Szukaj",
    cardNumber: "Numer karty",
    expiry: "Data ważności",
    cardCode: "Kod bezpieczeństwa",
    holder: "Posiadacz karty",
  },
  tr: {
    signIn: "Giriş yap",
    signUp: "Kayıt ol",
    username: "Kullanıcı adı",
    code: "Doğrulama kodu",
    reset: "Şifremi unuttum",
    search: "Ara",
    cardNumber: "Kart numarası",
    expiry: "Son kullanma tarihi",
    cardCode: "Güvenlik kodu",
    holder: "Kart sahibi",
  },
  ru: {
    signIn: "Войти",
    signUp: "Зарегистрироваться",
    username: "Логин",
    code: "Код подтверждения",
    reset: "Забыли пароль?",
    search: "Поиск",
    cardNumber: "Номер карты",
    expiry: "Срок действия",
    cardCode: "Код безопасности",
    holder: "Имя владельца карты",
  },
  zh: {
    signIn: "登录",
    signUp: "注册",
    username: "用户名",
    code: "验证码",
    reset: "忘记密码？",
    search: "搜索",
    cardNumber: "卡号",
    expiry: "有效期",
    cardCode: "安全码",
    holder: "持卡人",
  },
  "zh-Hant": {
    signIn: "登入",
    signUp: "註冊",
    username: "帳號",
    code: "驗證碼",
    reset: "忘記密碼？",
    search: "搜尋",
    cardNumber: "卡號",
    expiry: "有效期限",
    cardCode: "安全碼",
    holder: "持卡人姓名",
  },
  ja: {
    signIn: "ログイン",
    signUp: "新規登録",
    username: "ユーザー名",
    code: "認証コード",
    reset: "パスワードをお忘れの方",
    search: "検索",
    cardNumber: "カード番号",
    expiry: "有効期限",
    cardCode: "セキュリティコード",
    holder: "カード名義",
  },
  ko: {
    signIn: "로그인",
    signUp: "회원가입",
    username: "아이디",
    code: "인증번호",
    reset: "비밀번호 찾기",
    search: "검색",
    cardNumber: "카드 번호",
    expiry: "유효기간",
    cardCode: "보안코드",
    holder: "카드 소유자",
  },
  uk: {
    signIn: "Увійти",
    signUp: "Зареєструватися",
    username: "Логін",
    code: "Код підтвердження",
    reset: "Забули пароль?",
    search: "Пошук",
    cardNumber: "Номер картки",
    expiry: "Термін дії",
    cardCode: "CVV",
    holder: "Власник картки",
  },
  ar: {
    signIn: "تسجيل الدخول",
    signUp: "إنشاء حساب",
    username: "اسم المستخدم",
    code: "رمز التحقق",
    reset: "نسيت كلمة المرور؟",
    search: "بحث",
    cardNumber: "رقم البطاقة",
    expiry: "تاريخ الانتهاء",
    cardCode: "رمز الأمان",
    holder: "اسم حامل البطاقة",
  },
  fa: {
    signIn: "ورود",
    signUp: "ثبت\u200cنام",
    username: "نام کاربری",
    code: "کد تأیید",
    reset: "فراموشی رمز عبور",
    search: "جستجو",
    cardNumber: "شماره کارت",
    expiry: "تاریخ انقضا",
    cardCode: "CVV2",
    holder: "نام دارنده کارت",
  },
  he: {
    signIn: "התחברות",
    signUp: "הרשמה",
    username: "שם משתמש",
    code: "קוד אימות",
    reset: "שכחת סיסמה?",
    search: "חיפוש",
    cardNumber: "מספר כרטיס",
    expiry: "תוקף",
    cardCode: "קוד אבטחה",
    holder: "שם בעל הכרטיס",
  },
  hi: {
    signIn: "लॉग इन करें",
    signUp: "खाता बनाएं",
    username: "उपयोगकर्ता नाम",
    code: "सत्यापन कोड",
    reset: "पासवर्ड भूल गए?",
    search: "खोजें",
    cardNumber: "कार्ड नंबर",
    expiry: "समाप्ति तिथि",
    cardCode: "CVV",
    holder: "कार्डधारक का नाम",
  },
  id: {
    signIn: "Masuk",
    signUp: "Daftar",
    username: "Nama pengguna",
    code: "Kode verifikasi",
    reset: "Lupa kata sandi?",
    search: "Cari",
    cardNumber: "Nomor kartu",
    expiry: "Tanggal kedaluwarsa",
    cardCode: "Kode keamanan",
    holder: "Nama pemegang kartu",
  },
  th: {
    signIn: "เข้าสู่ระบบ",
    signUp: "สมัครสมาชิก",
    username: "ชื่อผู้ใช้",
    code: "รหัสยืนยัน",
    reset: "ลืมรหัสผ่าน?",
    search: "ค้นหา",
    cardNumber: "หมายเลขบัตร",
    expiry: "วันหมดอายุ",
    cardCode: "รหัสความปลอดภัย",
    holder: "ชื่อบนบัตร",
  },
  vi: {
    signIn: "Đăng nhập",
    signUp: "Đăng ký",
    username: "Tên đăng nhập",
    code: "Mã xác minh",
    reset: "Quên mật khẩu?",
    search: "Tìm kiếm",
    cardNumber: "Số thẻ",
    expiry: "Ngày hết hạn",
    cardCode: "Mã bảo mật",
    holder: "Tên chủ thẻ",
  },
};

function field(html: string, selector = "#f"): HTMLInputElement {
  document.body.innerHTML = html;
  return document.querySelector(selector) as HTMLInputElement;
}

describe.each(Object.entries(PAGES))("a page in %s", (_, page) => {
  it("signs in", () => {
    const email = field(`<form>
      <input id="f" type="email">
      <input id="p" type="password">
      <button type="submit">${page.signIn}</button>
    </form>`);
    const password = document.querySelector("#p") as HTMLInputElement;
    expect(fieldKind(email)).toBe("login");
    expect(fieldKind(password)).toBe("login");
    expect(isUnsurePasswordField(password)).toBe(false);
  });

  it("signs in with the email first", () => {
    const email = field(`<form><input id="f" type="email"><button type="submit">${page.signIn}</button></form>`);
    expect(fieldKind(email)).toBe("login");
    expect(maySignIn(email)).toBe(true);
  });

  it("signs up", () => {
    const email = field(`<form>
      <input id="f" type="email">
      <input id="p" type="password">
      <button type="submit">${page.signUp}</button>
    </form>`);
    expect(fieldKind(email)).toBe("email");
    expect(maySignIn(email)).toBe(false);
    expect(fieldKind(document.querySelector("#p"))).toBe("new-password");
  });

  it("signs up, with a link to sign in instead", () => {
    const email = field(`<form>
      <input id="f" type="email">
      <input id="p" type="password">
      <button type="submit">${page.signUp}</button>
      <a href="/login">${page.signIn}</a>
    </form>`);
    expect(fieldKind(email)).toBe("email");
  });

  it("signs in, with a button to sign up instead", () => {
    const email = field(`<form>
      <input id="f" type="email">
      <input type="password">
      <button type="submit">${page.signIn}</button>
      <button type="button">${page.signUp}</button>
    </form>`);
    expect(fieldKind(email)).toBe("login");
    expect(maySignIn(email)).toBe(true);
  });

  it("asks for a username", () => {
    expect(
      fieldKind(field(`<form><label for="f">${page.username}</label><input id="f"><input type="password"></form>`)),
    ).toBe("login");
  });

  it("links to resetting a forgotten password", () => {
    const password = field(`<form><input type="email"><input id="f" type="password"><button>→</button></form>
      <a href="#">${page.reset}</a>`);
    expect(isUnsurePasswordField(password)).toBe(false);
  });

  it("asks for a verification code", () => {
    expect(fieldKind(field(`<form><input id="f" placeholder="${page.code}"></form>`))).toBe("one-time-code");
  });

  it("has a search box that takes emails", () => {
    expect(fieldKind(field(`<form><input id="f" type="email" aria-label="${page.search}"></form>`))).toBeUndefined();
  });

  it("asks for a card", () => {
    document.body.innerHTML = `<form>
      <label for="n">${page.cardNumber}</label><input id="n">
      <label for="e">${page.expiry}</label><input id="e">
      <label for="c">${page.cardCode}</label><input id="c">
      <label for="h">${page.holder}</label><input id="h">
    </form>`;
    const parts = ["n", "e", "c", "h"].map((id) => cardPart(document.getElementById(id) as HTMLInputElement));
    expect(parts).toEqual(["number", "expiry", "code", "holder"]);
  });
});

describe("words that mean two things", () => {
  it("takes a German newsletter's “Anmelden” for subscribing", () => {
    const email = field(`<form class="newsletter-form">
      <input id="f" type="email" placeholder="E-Mail-Adresse">
      <button type="submit">Anmelden</button>
    </form>`);
    expect(fieldKind(email)).toBe("email");
  });

  it("takes German's “Kostenlos anmelden” for signing up", () => {
    const email = field(`<form>
      <input id="f" type="email">
      <input id="p" type="password">
      <button type="submit">Kostenlos anmelden</button>
    </form>`);
    expect(fieldKind(email)).toBe("email");
    expect(fieldKind(document.querySelector("#p"))).toBe("new-password");
  });

  it("keeps a Chinese captcha from passing for the code sent by text", () => {
    document.body.innerHTML = `<form>
      <input id="captcha" placeholder="图形验证码">
      <input id="sms" placeholder="短信验证码">
    </form>`;
    expect(fieldKind(document.querySelector("#captcha"))).toBeUndefined();
    expect(fieldKind(document.querySelector("#sms"))).toBe("one-time-code");
  });

  it("reads half-width katakana", () => {
    expect(fieldKind(field(`<form><input id="f" type="email"><button>ﾛｸﾞｲﾝ</button></form>`))).toBe("login");
  });
});

describe("a language the lexicon doesn't know", () => {
  it("still tells a sign-in by where its forgotten-password link goes", () => {
    const password = field(`<form><input type="email"><input id="f" type="password"><button>Σύνδεση</button></form>
      <a href="/account/forgot-password">Ξεχάσατε τον κωδικό;</a>`);
    expect(isUnsurePasswordField(password)).toBe(false);
  });

  it("is unsure without one", () => {
    const password = field(`<form><input type="email"><input id="f" type="password"><button>Σύνδεση</button></form>
      <a href="/help">Βοήθεια</a>`);
    expect(isUnsurePasswordField(password)).toBe(true);
  });
});
