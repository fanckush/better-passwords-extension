import type { Lexicon } from "./index.ts";

/** Persian. Its "ی" and "ک" fold to Arabic's, and the joiner in "ثبت‌نام" is dropped. */
export const fa: Lexicon = {
  username: ["نام کاربری", "کاربر"],
  email: ["ایمیل", "پست الکترونیک"],
  password: ["رمز عبور", "گذرواژه"],
  signUp: ["ثبت نام", "ایجاد حساب", "عضویت"],
  signIn: ["ورود"],
  optional: ["اختیاری"],
  personName: ["نام خانوادگی"],
  newsletter: ["خبرنامه"],
  passwordReset: ["فراموش"],
  search: ["جستجو", "جست و جو"],
  oneTimeCode: ["کد (تأیید|امنیتی)", "یک بار مصرف", "احراز هویت", "دو مرحله"],
  maybeCode: ["کد"],
  notCode: ["کارت", "تلفن", "موبایل", "همراه", "کد پستی", "تخفیف", "هدیه", "دعوت", "بازیابی", "پشتیبان"],
  cardNumber: ["شماره کارت"],
  cardExpiry: ["انقضا"],
  month: ["ماه"],
  year: ["سال"],
  cardHolder: ["دارنده کارت", "صاحب کارت"],
  birthDate: ["تولد"],
};
