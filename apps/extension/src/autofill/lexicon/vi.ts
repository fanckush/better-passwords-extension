import type { Lexicon } from "./index.ts";

/**
 * Vietnamese. Folding drops its tone marks ("Đăng nhập" is "đang nhap"), but "đ" is a letter of
 * its own: entries take both, as "[đd]". "Thẻ" (card) folds to "the", so it's only matched in phrases.
 */
export const vi: Lexicon = {
  username: ["ten [đd]ang nhap", "ten nguoi dung"],
  email: ["thu [đd]ien tu"],
  password: ["mat khau"],
  signUp: ["[đd]ang ky", "tao tai khoan"],
  signIn: ["[đd]ang nhap"],
  optional: ["khong bat buoc", "tuy chon"],
  personName: ["(?<![a-z])ho (va )?ten(?![a-z])"],
  newsletter: ["ban tin"],
  passwordReset: ["(?<![a-z])quen(?![a-z])"],
  search: ["tim kiem"],
  oneTimeCode: ["ma xac (minh|thuc|nhan)", "xac thuc (hai|2) (buoc|yeu to)"],
  notCode: [
    "the tin dung",
    "(?<![a-z])so the(?![a-z])",
    "[đd]ien thoai",
    "ma buu chinh",
    "giam gia",
    "khuyen mai",
    "qua tang",
    "gioi thieu",
    "khoi phuc",
    "du phong",
  ],
  cardNumber: ["(?<![a-z])so the(?![a-z])"],
  cardCode: ["ma bao mat"],
  cardExpiry: ["het han", "hieu luc"],
  month: ["(?<![a-z])thang(?![a-z])"],
  year: ["(?<![a-z])nam(?![a-z])"],
  cardHolder: ["(?<![a-z])chu the(?![a-z])", "ten tren the"],
  birthDate: ["ngay sinh"],
};
