import { describe, expect, it } from "vitest";
import {
  fieldKind,
  isLoginField,
  isUnsurePasswordField,
  maySignIn,
  oneTimeCodeGroup,
} from "../../src/autofill/fields.ts";

function field(html: string, selector = "#f"): HTMLInputElement {
  document.body.innerHTML = html;
  return document.querySelector(selector) as HTMLInputElement;
}

describe("isLoginField", () => {
  it.each([
    ["password field", `<input id="f" type="password">`],
    ["current-password", `<input id="f" type="password" autocomplete="current-password">`],
    ["explicit username", `<input id="f" autocomplete="username">`],
    ["email next to a password", `<form><input id="f" type="email"><input type="password"></form>`],
    ["login-named text field", `<form><input id="f" name="login"><input type="password"></form>`],
    ["username-first step", `<form><input id="f" type="email" autocomplete="username webauthn"></form>`],
    ["text field with the email keyboard", `<form><input id="f" inputmode="email"><input type="password"></form>`],
    ["field named by its label", `<form><label for="f">Login</label><input id="f"><input type="password"></form>`],
    [
      // XING's: marked as an email, but named for the account
      "forgot-password email named username",
      `<form><label for="f">E-mail</label><input id="f" type="email" name="username" autocomplete="email"><button>Next</button></form>`,
    ],
    ["lone field named identifier", `<form><input id="f" type="email" name="identifier"></form>`],
    ["sign-in's email step", `<form><input id="f" type="email" name="email"><button>Sign in</button></form>`],
  ])("accepts a %s", (_, html) => {
    expect(isLoginField(field(html))).toBe(true);
  });

  it.each([
    ["sign-up password", `<input id="f" type="password" autocomplete="new-password">`],
    ["search box", `<form><input id="f" type="search"><input type="password"></form>`],
    ["newsletter email", `<form><input id="f" type="email"></form>`],
    ["one-time code", `<form><input id="f" autocomplete="one-time-code"><input type="password"></form>`],
    ["unrelated text field", `<form><input id="f" name="city"><input type="password"></form>`],
    // "회사번호" holds "사번", an employee number
    ["company's number in Korean", `<form><input id="f" placeholder="회사번호"><input type="password"></form>`],
    ["lone field named for a user's detail", `<form><input id="f" name="user[first_name]"></form>`],
    ["disabled field", `<input id="f" type="password" disabled>`],
    ["checkbox", `<form><input id="f" type="checkbox" name="remember-login"><input type="password"></form>`],
  ])("ignores a %s", (_, html) => {
    expect(isLoginField(field(html))).toBe(false);
  });

  it("ignores things that are not inputs", () => {
    document.body.innerHTML = `<textarea id="t"></textarea>`;
    expect(isLoginField(document.querySelector("#t"))).toBe(false);
    expect(isLoginField(null)).toBe(false);
  });
});

describe("fieldKind", () => {
  it.each(["创建账号", "注册", "建立帳號", "註冊", "新規登録", "アカウントを作成", "회원 가입", "계정 만들기"])(
    "recognizes a sign-up form with a %s button",
    (button) => {
      const email = field(`<form>
        <input id="f" type="email" autocomplete="off">
        <input type="password">
        <button type="submit">${button}</button>
      </form>`);

      expect(fieldKind(email)).toBe("email");
      expect(maySignIn(email)).toBe(false);
      expect(fieldKind(email.form?.querySelector('input[type="password"]') ?? null)).toBe("new-password");
    },
  );

  it.each([
    ["登录", "还没注册？"],
    ["登入", "還沒註冊？"],
    ["ログイン", "新規登録"],
    ["로그인", "회원가입"],
  ])("keeps a form with a %s submit button and a %s secondary button as sign-in", (login, signup) => {
    const email = field(`<form>
      <input id="f" type="email">
      <input type="password">
      <button type="submit">${login}</button>
      <button type="button">${signup}</button>
    </form>`);

    expect(fieldKind(email)).toBe("login");
    expect(maySignIn(email)).toBe(true);
    expect(fieldKind(email.form?.querySelector('input[type="password"]') ?? null)).toBe("login");
  });

  it.each([
    ["new-password", `<input id="f" type="password" autocomplete="new-password">`, "new-password"],
    [
      "password with confirmation",
      `<form><input type="email"><input id="f" type="password"><input type="password"></form>`,
      "new-password",
    ],
    [
      "confirmation field",
      `<form><input type="email"><input type="password"><input id="f" type="password"></form>`,
      "new-password",
    ],
    [
      "change password: new",
      `<form><input type="password"><input id="f" type="password"><input type="password"></form>`,
      "new-password",
    ],
    [
      "change password: current",
      `<form><input id="f" type="password"><input type="password"><input type="password"></form>`,
      "login",
    ],
    [
      // JYSK's sign-up
      "confirmation marked current-password by mistake",
      `<form><input type="email"><input name="password" type="password" autocomplete="new-password">
       <input id="f" name="passwordConfirm" type="password" autocomplete="current-password"></form>`,
      "new-password",
    ],
    [
      "current password asked for after the new one, to confirm the change",
      `<form><input name="new_password" type="password" autocomplete="new-password">
       <label for="f">Your password, to confirm the change</label>
       <input id="f" name="password" type="password" autocomplete="current-password"></form>`,
      "login",
    ],
    [
      "current password after the new one, named for confirming with it",
      `<form><input name="new_password" type="password" autocomplete="new-password">
       <input id="f" name="confirm_current_password" type="password" autocomplete="current-password"></form>`,
      "login",
    ],
    [
      // ElevenLabs's sign-up
      "sign-up's only password marked current-password by mistake",
      `<form method="POST" action="/sign-up"><label for="email">Email</label>
       <input type="email" name="email" autocomplete="email">
       <input id="f" type="password" name="password" autocomplete="current-password"><button type="button"></button>
       <label><input type="checkbox" name="terms">I agree to the <a href="/terms-of-use">Terms of Service</a></label>
       <button>Sign up</button></form>`,
      "new-password",
    ],
    [
      "sign-in password marked current-password, with a sign-up button beside",
      `<form action="/register-or-continue"><input type="email" name="email">
       <input id="f" type="password" autocomplete="current-password"><button>Continue</button>
       <button type="button">Sign up</button></form>`,
      "login",
    ],
    [
      "sign-in password marked current-password, with a reset link, in a form named for signing up",
      `<form action="/sign-up"><input type="email" name="email">
       <input id="f" type="password" autocomplete="current-password"><a href="/forgot-password">Forgot password?</a>
       <button>Join</button></form>`,
      "login",
    ],
    [
      "current password asked for to register a security key",
      `<form action="/security-keys/register"><input id="f" type="password" autocomplete="current-password">
       <button>Register</button></form>`,
      "login",
    ],
    [
      "sign-up form by its button",
      `<form><input type="email"><input id="f" type="password"><button>Create account</button></form>`,
      "new-password",
    ],
    ["login form", `<form><input type="email"><input id="f" type="password"><button>Sign in</button></form>`, "login"],
    [
      // Crunchbase's last sign-up step
      "optional password next to a full name",
      `<form><label for="n">Full name*</label><input id="n" required>
       <label for="f">Password (Optional)</label><input id="f" type="password"><button>Continue</button></form>`,
      "new-password",
    ],
    [
      "optional password",
      `<form><input id="f" type="password" placeholder="Password (optional)"></form>`,
      "new-password",
    ],
    [
      "password asked for with a name, outside any form",
      `<div><div><input autocomplete="given-name"></div><div><input id="f" type="password"></div></div>`,
      "new-password",
    ],
    [
      "password next to a field named name",
      `<form><input name="name"><input id="f" type="password"><button>Next</button></form>`,
      "new-password",
    ],
    [
      "sign-up email next to a name",
      `<form><input autocomplete="name"><input id="f" type="email"><input type="password"></form>`,
      "email",
    ],
    [
      "password next to a username",
      `<form><input name="username"><input id="f" type="password"><button>Continue</button></form>`,
      "login",
    ],
    [
      // TAB Bank's: only the placeholder says what it is
      "sign-in username called an access ID",
      `<form method="POST" autocomplete="OFF" action="/start/TABUT">
       <input id="f" type="text" name="aid" size="8" placeholder="Access ID">
       <input id="passcode" type="password" name="passcode" size="8" placeholder="Password">
       <button type="submit" name="Submit">Log In</button></form>`,
      "login",
    ],
    [
      // a profile page's name fields aren't the sign-in's
      "password away from a name, outside any form",
      `<div><input autocomplete="given-name"></div><div><input type="email"><input id="f" type="password"></div>`,
      "login",
    ],
    [
      "change password: current, on a form with a name",
      `<form><input autocomplete="name"><input id="f" type="password"><input type="password"><input type="password"></form>`,
      "login",
    ],
    [
      "sign-up email",
      `<form><input id="f" type="email"><input type="password" autocomplete="new-password"></form>`,
      "email",
    ],
    [
      "sign-up email marked as username",
      `<form><input id="f" type="email" autocomplete="username"><input type="password" autocomplete="new-password"></form>`,
      "email",
    ],
    [
      "email on a register form without a password yet",
      `<form id="register"><input id="f" type="email" name="email"><button>Continue</button></form>`,
      "email",
    ],
    ["login email", `<form><input id="f" type="email"><input type="password"><button>Log in</button></form>`, "login"],
    [
      "sign-up email with the email keyboard",
      `<form><input id="f" type="text" inputmode="email"><input type="password" autocomplete="new-password"></form>`,
      "email",
    ],
    [
      // no form, no name, a generated id: only the label says what it is (a Salesforce sign-up)
      "sign-up email named by its label",
      `<div><label for="f">*E-Mail-Adresse (Login)</label><input id="f" type="text"></div>
       <input type="password"><input type="password"><button>REGISTRIEREN</button>`,
      "email",
    ],
    ["newsletter email", `<form><input id="f" type="email"><button>Subscribe</button></form>`, "email"],
    ["lone field with the email keyboard", `<input id="f" type="text" inputmode="email">`, "email"],
    ["lone field named by its label", `<label for="f">E-Mail</label><input id="f" type="text">`, "email"],
    [
      "forgot-password email named username",
      `<form><input id="f" type="email" name="username" autocomplete="email"><button>Next</button></form>`,
      "login",
    ],
    ["sign-in's email step", `<form><input id="f" type="email"><button>Log in</button></form>`, "login"],
    [
      // like many sites: the sign-in's email field marked as an email, not as the username
      "sign-in email marked email",
      `<form><input id="f" type="email" autocomplete="email"><input type="password"><button>Sign in</button></form>`,
      "login",
    ],
    [
      // Raisin's: every field marked new-password, to keep the browser's lists away
      "sign-in email marked new-password",
      `<form><label for="f">Email</label><input id="f" name="email" type="text" autocomplete="new-password">
       <input name="password" type="password" autocomplete="new-password"><a>Forgot password</a><button>Log in</button></form>`,
      "login",
    ],
    [
      "sign-in password marked new-password",
      `<form><input name="email" type="text" autocomplete="new-password">
       <input id="f" name="password" type="password" autocomplete="new-password"><button>Log in</button></form>`,
      "login",
    ],
    [
      "sign-up email marked new-password",
      `<form><input id="f" name="email" type="email" autocomplete="new-password">
       <input type="password" autocomplete="new-password"><button>Create account</button></form>`,
      "email",
    ],
    [
      "sign-up password next to an email marked new-password",
      `<form><input name="email" type="email" autocomplete="new-password">
       <input id="f" type="password" autocomplete="new-password"><button>Create account</button></form>`,
      "new-password",
    ],
    [
      // marked so only to keep the browser's lists away, but nothing says it signs in
      "sign-up password with a vague button, next to an email marked new-password",
      `<form><input name="email" autocomplete="new-password">
       <input id="f" type="password" autocomplete="new-password"><button>Continue</button></form>`,
      "new-password",
    ],
    [
      "sign-up email with a vague button, marked new-password",
      `<form><input id="f" name="email" autocomplete="new-password">
       <input type="password" autocomplete="new-password"><button>Continue</button></form>`,
      "email",
    ],
    [
      "sign-up password with a sign-in alternative, next to an email marked new-password",
      `<form><input name="email" autocomplete="new-password"><input id="f" type="password" autocomplete="new-password">
       <button>Create account</button><button type="button">Sign in with Google</button></form>`,
      "new-password",
    ],
    [
      "sign-up password next to a sign-in form, both marked new-password",
      `<form><input name="email" autocomplete="new-password"><input type="password" autocomplete="new-password">
       <a>Forgot password?</a><button>Log in</button></form>
       <form><input name="email" autocomplete="new-password"><input id="f" type="password" autocomplete="new-password">
       <button>Continue</button></form>`,
      "new-password",
    ],
    [
      "settings' new password next to an account email marked new-password",
      `<form><label for="e">Account email</label><input id="e" name="email" autocomplete="new-password">
       <input id="f" type="password" autocomplete="new-password"><button>Save</button></form>`,
      "new-password",
    ],
    [
      "new password shown as text",
      `<form><input type="email"><input id="f" name="password" type="text" autocomplete="new-password"></form>`,
      undefined,
    ],
    [
      // 126 Mail's (issue #56): a hidden decoy for the browser to fill, and nothing marked new-password
      "sign-in password after a hidden decoy",
      `<form><input name="email" type="text" autocomplete="off" placeholder="邮箱账号或手机号码">
       <input type="password" style="display:none;width:0;height:0;"><input id="f" name="password" type="password">
       <a href="https://id.163.com/mail/retrievepassword">忘记密码</a></form>`,
      "login",
    ],
    [
      // 126 Mail's (issue #56): only the password marked new-password, to keep the browser out
      "sign-in's only password marked new-password, next to an email marked off",
      `<form><input name="email" type="text" autocomplete="off" placeholder="邮箱账号或手机号码">
       <input id="f" name="password" type="password" autocomplete="new-password" placeholder="输入密码">
       <a href="javascript:void(0);">登&nbsp;&nbsp;录</a><a href="https://id.163.com/mail/retrievepassword">忘记密码</a></form>`,
      "login",
    ],
    [
      "sign-in's only password marked new-password, by its submit button",
      `<form><input name="email" type="email" autocomplete="off">
       <input id="f" type="password" autocomplete="new-password"><button>Log in</button></form>`,
      "login",
    ],
    [
      // VFS Global's (in Turkish), with its hidden fields for the browser to fill
      "sign-in password before a hidden, named one",
      `<form autocomplete="new-form"><label for="email">E posta*</label>
       <input name="username" autocomplete="username" style="display:none">
       <input id="email" type="text" placeholder="name@example.com" autocomplete="email">
       <label for="f">Şifre*</label><input id="f" type="password" autocomplete="password">
       <input id="password1" name="password1" type="password" autocomplete="new-password1" style="display:none">
       <button> Oturum Aç </button><a>Şifremi Unuttum</a><a>Bir Hesabım Yok</a></form>`,
      "login",
    ],
    [
      "email of a sign-in with a second, hidden password",
      `<form><input id="f" type="text" placeholder="name@example.com" autocomplete="email"><input type="password">
       <input name="password1" type="password" style="display:none"><button>Sign In</button></form>`,
      "login",
    ],
    [
      "sign-up password before a hidden confirmation, in a form that links to resetting one",
      `<form><input type="email"><input id="f" type="password">
       <input name="confirm" type="password" style="display:none"><a href="/forgot-password">Forgot password?</a>
       <button>Create account</button></form>`,
      "new-password",
    ],
    [
      "sign-up confirmation that's hidden for now, but named",
      `<form><input type="email"><input id="f" type="password">
       <input name="confirm" type="password" style="display:none"></form>`,
      "new-password",
    ],
    [
      // a reset form's button offers a password reset too, but no link of its own goes to one
      "reset form's one new password next to the account's email",
      `<form><input name="email" type="email"><input id="f" type="password" autocomplete="new-password">
       <button>Reset password</button></form>`,
      "new-password",
    ],
    [
      "reset form's one new password next to the account's email shown read-only",
      `<form><input name="email" type="email" value="me@example.com" readonly>
       <input id="f" type="password" autocomplete="new-password"><button>Continue</button>
       <a href="/forgot-password">Send a new link</a></form>`,
      "new-password",
    ],
    [
      "sign-up's one new password, in a form that links to resetting one",
      `<form><input name="email" type="email"><input id="f" type="password" autocomplete="new-password">
       <a href="/forgot-password">Forgot password?</a><button>Create account</button></form>`,
      "new-password",
    ],
    [
      "change password: new, marked new-password next to the current one, with a reset link",
      `<form><input name="email" type="email"><input type="password" autocomplete="current-password">
       <input id="f" type="password" autocomplete="new-password">
       <a href="/forgot-password">Forgot your current password?</a><button>Save</button></form>`,
      "new-password",
    ],
    [
      "sign-up's one new password, outside any form, on a page that links to resetting one",
      `<a href="/forgot-password">Forgot password?</a>
       <div><input name="email" type="email"><input id="f" type="password" autocomplete="new-password"></div>`,
      "new-password",
    ],
  ])("classifies a %s", (_, html, kind) => {
    expect(fieldKind(field(html))).toBe(kind);
  });

  // Sklum's sign-in dialog, as of 2026-12: no <form>, and the sign-up is its other, hidden tab
  const sklum = (signIn: string) => `<div class="c-modal__wrapper">
    <button type="button" data-auth="register">Ich bin neu</button>
    <button type="button" data-auth="login">Ich bin bereits Kunde</button>
    <div class="form o-form js-registerContent" style="display:none">
      <button type="button">Weiter mit E-Mail</button>
      <div><label for="first">Vorname*</label><input id="first" name="customer_firstname_signup" type="text"></div>
      <div><label for="last">Nachname*</label><input id="last" name="customer_lastname_signup" type="text"></div>
      <div><label for="email_signup">E-Mail*</label><input id="email_signup" name="email_signup" type="email"></div>
      <div><label for="passwd_signup">Passwort*</label>
        <input id="passwd_signup" name="passwd_signup" type="password" autocomplete="off"></div>
      <button>Senden</button>
    </div>
    <div class="c-modal__login js-authLogin">
      <button class="js-googleOauth"></button>
      <div id="login_form" class="form o-form">
        <div><label for="email_login">E-Mail</label><input id="email_login" name="email_login" type="email"></div>
        <div><label for="password_login">Passwort</label>
          <input id="password_login" name="password_login" type="password" autocomplete="off"></div>
        <button class="js-show-password-modal-login"></button>
        <input type="checkbox" id="checkNewsletterLogin" name="checkNewsletterLogin">
        ${signIn}
      </div>
    </div>
  </div>`;

  it.each([
    [
      "a link to reset the password",
      `<button type="submit">Weiter mit E-Mail</button><a href="/de/passwort-vergessen">Klicken Sie hier!</a>`,
    ],
    ["a button that signs in", `<button type="submit">Einloggen</button>`],
  ])("tells a sign-in with no form from the sign-up next to it, by %s", (_, signIn) => {
    const password = field(sklum(signIn), "#password_login");
    const kindOf = (id: string) => fieldKind(document.getElementById(id));
    expect(fieldKind(password)).toBe("login");
    expect(kindOf("email_login")).toBe("login");
    expect(isUnsurePasswordField(password)).toBe(false);
    expect(kindOf("email_signup")).toBe("email");
    expect(kindOf("passwd_signup")).toBe("new-password");
  });

  it("doesn't take one of two groups of fields for a sign-in when nothing says it is", () => {
    const password = field(sklum(`<button>Weiter</button>`), "#password_login");
    expect(fieldKind(password)).toBe("new-password");
  });

  // Maeil Business Newspaper's (sso.mk.co.kr), as of 2026-12: two sign-ins in tabs, by ID or by
  // employee number, outside the <form> that sends them
  it.each(["username", "password", "empNo", "empNoPassword"])(
    "offers saved logins on both tabs of a sign-in by ID or employee number: %s",
    (id) => {
      const el = field(
        `<div>
          <div id="login-tab01">
            <input id="username" type="text" name="username" placeholder="아이디를 입력하세요" autocomplete="off">
            <input id="password" type="password" name="password" placeholder="비밀번호를 입력하세요" autocomplete="off">
            <div><input id="rememberMe" type="checkbox" name="rememberMe" hidden><label for="rememberMe">아이디 저장</label></div>
            <button id="kc-login" name="login">로그인</button>
          </div>
          <div id="login-tab02">
            <div><button type="button">매체선택</button></div>
            <input id="empNo" type="text" name="empNo" placeholder="사번을 입력하세요" autocomplete="off">
            <input id="empNoPassword" type="password" name="empNoPassword" placeholder="비밀번호를 입력하세요" autocomplete="off">
            <div><input id="idsave" type="checkbox" hidden><label for="idsave">사번 저장</label></div>
            <button id="kc-empNo-login" name="login">로그인</button>
          </div>
          <form id="kc-form-login" method="post" action="/login-actions/authenticate">
            <input type="hidden" name="username"><input type="hidden" name="password">
          </form>
        </div>`,
        `#${id}`,
      );
      expect(fieldKind(el)).toBe("login");
      expect(isUnsurePasswordField(el)).toBe(false);
    },
  );

  it("doesn't take a sign-up next to a sign-in for one, for its Google button", () => {
    const password = field(
      `<div><input type="email"><input type="password"><button>Log in</button></div>
       <div><button>Sign in with Google</button><input type="email"><input id="f" type="password"><button>Continue</button></div>`,
    );
    expect(fieldKind(password)).toBe("new-password");
  });

  // Namecheap's signed-out page, as of 2026-12: one ASP.NET form around the whole page, with a
  // sign-in in its header, another in the page and a newsletter in the footer
  const namecheap = (
    reset: string,
    button: string,
  ) => `<form id="aspnetForm" method="post" action="/myaccount/signout/">
    <header>
      <button>Sign in</button>
      <fieldset>
        <input id="header_user" type="text" name="LoginUserName" maxlength="20" placeholder="Username">
        <div><input id="header_password" type="password" name="LoginPassword" placeholder="Password"></div>
        <a href="/myaccount/login/">Sign In</a>
        <a href="https://ap.www.namecheap.com/ResetPassword">Forgot your password?</a>
        <a href="/myaccount/signup/">Sign up</a>
      </fieldset>
    </header>
    <div><fieldset>
      <div><label for="LoginUserName">Username</label>
        <input id="user" type="text" name="LoginUserName" maxlength="20" placeholder="Username" autocomplete="on"></div>
      <div><label for="LoginPassword">Password</label>
        <div><input id="password" type="password" name="LoginPassword" placeholder="Password" autocomplete="on"></div></div>
      ${reset}
      <input type="submit" value="${button}">
    </fieldset></div>
    <footer><fieldset>
      <input id="newsletter" type="email" name="email" placeholder="name@example.com" aria-labelledby="join-newsletter">
      <button type="button">Join</button>
    </fieldset></footer>
  </form>`;

  it("offers saved logins, not a strong password, on two sign-ins in one form around the page", () => {
    const newsletter = field(
      namecheap(`<a href="https://ap.www.namecheap.com/ResetPassword">Forgot username or password?</a>`, "Sign in"),
      "#newsletter",
    );
    for (const id of ["header_user", "header_password", "user", "password"]) {
      expect(fieldKind(document.getElementById(id)), id).toBe("login");
    }
    expect(isUnsurePasswordField(document.getElementById("password") as HTMLInputElement)).toBe(false);
    expect(fieldKind(newsletter)).toBe("email");
    expect(maySignIn(newsletter)).toBe(false);
  });

  it("still suggests a strong password on a sign-up sharing one form with a sign-in", () => {
    const password = field(namecheap("", "Create account"), "#password");
    expect(fieldKind(password)).toBe("new-password");
    expect(fieldKind(document.getElementById("header_password"))).toBe("login");
  });

  it("offers 126 Mail's saved logins, not a strong password, on its sign-in form (issue #56)", () => {
    // 126 and 163 Mail's, as of 2026-12: a hidden decoy, and the password marked new-password
    const password = field(`<form id="login-form">
      <input name="email" type="text" autocomplete="off" placeholder="邮箱账号或手机号码">
      <input type="password" style="display:none;width:0;height:0;">
      <input id="f" name="password" maxlength="50" type="password" autocomplete="new-password" placeholder="输入密码">
      <input maxlength="50" type="text" id="pwdtext" placeholder="输入密码">
      <input name="checkcode" type="text" maxlength="4" autocomplete="off" placeholder="验证码" style="display:none">
      <a href="javascript:void(0);" id="dologin">登&nbsp;&nbsp;录</a>
      <input id="un-login" type="checkbox"><label for="un-login">30天内免登录</label>
      <a href="https://id.163.com/mail/retrievepassword">忘记密码</a>
      <a href="https://mail.163.com/register/index.htm?from=126mail">注册新账号</a>
    </form>`);
    const email = password.form?.querySelector<HTMLInputElement>('[name="email"]') ?? null;

    expect(fieldKind(password)).toBe("login");
    expect(fieldKind(email)).toBe("login");
    expect(isUnsurePasswordField(password)).toBe(false);
  });

  it.each([
    [
      "chosen username on a sign-up form",
      `<form><input id="f" name="username"><input type="password" autocomplete="new-password"></form>`,
    ],
    ["search box", `<input id="f" type="search">`],
    ["search box that takes emails", `<input id="f" type="text" inputmode="email" autocomplete="search">`],
    [
      // Outlook's: a plain text field whose label mentions email
      "search box that mentions email",
      `<input id="f" type="text" role="combobox" aria-label="Search for email, meetings, files and more." placeholder="Search">`,
    ],
    ["field in a search landmark", `<div role="search"><input id="f" type="text" aria-label="Email"></div>`],
    ["unrelated text field", `<form><input id="f" name="city"><button>Subscribe</button></form>`],
  ])("ignores a %s", (_, html) => {
    expect(fieldKind(field(html))).toBeUndefined();
  });
});

describe("verification code fields", () => {
  it.each([
    // GitHub's, as of 2026
    [
      "GitHub's marked field",
      `<form><input id="f" name="app_otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="XXXXXX"></form>`,
    ],
    ["field named otp", `<form><input id="f" name="otp"></form>`],
    ["field named app_otp", `<form><input id="f" name="app_otp"></form>`],
    ["field labelled for an authenticator", `<form><label for="f">Authentication code</label><input id="f"></form>`],
    [
      // Supabase's, as of 2026: the label names the div around the input
      "field whose wrapper is labelled",
      `<form><label for="w">Authentication code</label><div id="w"><input id="f" name="code" autocomplete="off" placeholder="XXXXXX"></div></form>`,
    ],
    ["two-factor field", `<form><input id="f" name="two_factor_token" type="tel"></form>`],
    ["number-typed code", `<form><input id="f" type="number" name="totp"></form>`],
    ["short numeric field named code", `<form><input id="f" name="code" inputmode="numeric"></form>`],
    ["6-digit field by its pattern", `<form><input id="f" name="pin_code" pattern="\\d{6}"></form>`],
    [
      "unnamed short field on a two-factor page",
      `<h1>Two-factor authentication</h1><form><input id="f" maxlength="6"></form>`,
    ],
  ])("recognises a %s", (_, html) => {
    expect(fieldKind(field(html))).toBe("one-time-code");
  });

  it.each([
    ["card security code", `<form><input id="f" name="security_code" autocomplete="cc-csc"></form>`],
    [
      "CVC beside a card number",
      `<form><input autocomplete="cc-number"><input id="f" name="code" maxlength="4" inputmode="numeric"></form>`,
    ],
    ["zip code", `<form><input id="f" name="zip_code" inputmode="numeric" maxlength="5"></form>`],
    ["postal code", `<form><input id="f" name="code" autocomplete="postal-code" maxlength="5"></form>`],
    ["promo code", `<form><input id="f" name="promo_code"></form>`],
    ["phone number", `<form><input id="f" type="tel" name="phone"></form>`],
    ["recovery code", `<form><input id="f" name="recovery_code"></form>`],
    ["plain text field named code", `<form><input id="f" name="code"></form>`],
    [
      "field in a labelled wrapper with other fields",
      `<form><label for="w">Authentication code</label><div id="w"><input id="f" name="note"><input name="other"></div></form>`,
    ],
    ["field whose name only contains otp", `<form><input id="f" name="footprint" maxlength="6"></form>`],
    ["short numeric field elsewhere", `<form><input id="f" name="quantity" inputmode="numeric" maxlength="4"></form>`],
    ["email verification address", `<form><input id="f" type="email" name="verification_email"></form>`],
    ["search box for codes", `<form role="search"><input id="f" name="code" maxlength="6"></form>`],
  ])("leaves a %s alone", (_, html) => {
    expect(fieldKind(field(html))).not.toBe("one-time-code");
  });

  it("treats one box per digit as a single code field", () => {
    const boxes = Array.from({ length: 6 }, (_, i) => `<input id="b${i}" maxlength="1" inputmode="numeric">`).join("");
    document.body.innerHTML = `<form><div class="digits">${boxes}</div></form>`;
    const third = document.querySelector<HTMLInputElement>("#b2");
    expect(fieldKind(third)).toBe("one-time-code");
    expect(oneTimeCodeGroup(third as HTMLInputElement).map((b) => b.id)).toEqual(["b0", "b1", "b2", "b3", "b4", "b5"]);
  });

  it("finds boxes wrapped one per element", () => {
    const boxes = Array.from({ length: 4 }, (_, i) => `<span><input id="b${i}" maxlength="1"></span>`).join("");
    document.body.innerHTML = `<form><div>${boxes}</div></form>`;
    expect(oneTimeCodeGroup(document.querySelector("#b3") as HTMLInputElement)).toHaveLength(4);
  });

  it("finds boxes one character wide that allow a single digit", () => {
    const boxes = Array.from({ length: 6 }, (_, i) => `<input id="b${i}" size="1" pattern="[0-9]">`).join("");
    document.body.innerHTML = `<form><div>${boxes}</div></form>`;
    const third = document.querySelector<HTMLInputElement>("#b2");
    expect(fieldKind(third)).toBe("one-time-code");
    expect(oneTimeCodeGroup(third as HTMLInputElement)).toHaveLength(6);
  });

  it("doesn't take narrow fields that allow more than one digit for boxes", () => {
    const boxes = Array.from({ length: 6 }, (_, i) => `<input id="b${i}" size="1" pattern="[0-9]+">`).join("");
    document.body.innerHTML = `<form><div>${boxes}</div></form>`;
    const el = document.querySelector("#b2") as HTMLInputElement;
    expect(oneTimeCodeGroup(el)).toEqual([el]);
  });

  it("doesn't take a lone one-character field for a split code", () => {
    const el = field(`<form><input id="f" name="initial" maxlength="1"></form>`);
    expect(oneTimeCodeGroup(el)).toEqual([el]);
    expect(fieldKind(el)).toBeUndefined();
  });

  it("never offers logins in a code field", () => {
    expect(isLoginField(field(`<form><input id="f" autocomplete="one-time-code"><input type="password"></form>`))).toBe(
      false,
    );
  });
});

describe("isUnsurePasswordField", () => {
  it.each([
    [
      "password with a plain button",
      `<form><input type="email"><input id="f" type="password"><button>Continue</button></form>`,
    ],
    ["lone password", `<input id="f" type="password">`],
  ])("is unsure of a %s", (_, html) => {
    expect(isUnsurePasswordField(field(html))).toBe(true);
  });

  it.each([
    ["current-password", `<form><input id="f" type="password" autocomplete="current-password"></form>`],
    ["sign-in form", `<form><input type="email"><input id="f" type="password"><button>Log in</button></form>`],
    [
      "page with a forgotten-password link",
      `<form><input type="email"><input id="f" type="password"><button>Continue</button></form>
       <a href="/reset">Forgot your password?</a>`,
    ],
    ["new password", `<form><input id="f" type="password" autocomplete="new-password"></form>`],
    ["text field", `<form><input id="f" type="email"><input type="password"></form>`],
  ])("is sure of a %s", (_, html) => {
    expect(isUnsurePasswordField(field(html))).toBe(false);
  });
});

describe("maySignIn", () => {
  it.each([
    // claude.ai's: signs in or up with a code sent by email, nothing says which
    ["continue-with-email field", `<form><input id="f" type="email"><button>Continue with email</button></form>`],
    ["lone email field", `<form><input id="f" type="email"></form>`],
    [
      // OpenAI's (#46): one form for both, named so by where it posts
      "log-in-or-create-account form",
      `<form method="post" action="/log-in-or-create-account"><input id="f" type="email" name="email">
       <button type="submit">Continue</button><button type="button">Continue with Google</button></form>`,
    ],
  ])("lists saved logins on a %s", (_, html) => {
    const el = field(html);
    expect(fieldKind(el)).toBe("email");
    expect(maySignIn(el)).toBe(true);
  });

  it.each([
    ["sign-up's email", `<form><input id="f" type="email"><input type="password" autocomplete="new-password"></form>`],
    [
      "email of a form that creates an account",
      `<form><input id="f" type="email"><button>Create account</button></form>`,
    ],
    ["email of a form named for signing up", `<form action="/signup"><input id="f" type="email"></form>`],
    [
      "sign-up email on a form named for both",
      `<form action="/log-in-or-create-account"><input id="f" type="email"><button>Create account</button></form>`,
    ],
    ["newsletter email", `<form id="newsletter"><input id="f" type="email"></form>`],
    ["email with a subscribe button", `<form><input id="f" type="email"><button>Subscribe</button></form>`],
  ])("not on a %s", (_, html) => {
    const el = field(html);
    expect(fieldKind(el)).toBe("email");
    expect(maySignIn(el)).toBe(false);
  });
});
