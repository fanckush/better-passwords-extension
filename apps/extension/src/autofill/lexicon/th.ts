import type { Lexicon } from "./index.ts";

/** Thai, which writes no spaces between words. */
export const th: Lexicon = {
  username: ["ผู้ใช้"],
  email: ["อีเมล"],
  password: ["รหัสผ่าน"],
  signUp: ["สมัคร", "ลงทะเบียน", "สร้างบัญชี"],
  signIn: ["เข้าสู่ระบบ", "ล็อก ?อิน"],
  optional: ["ไม่บังคับ"],
  personName: ["นามสกุล"],
  newsletter: ["จดหมายข่าว", "รับข่าวสาร"],
  passwordReset: ["ลืม"],
  search: ["ค้นหา"],
  oneTimeCode: ["รหัสยืนยัน", "ครั้งเดียว", "ยืนยันตัวตน", "สองขั้นตอน"],
  maybeCode: ["รหัส"],
  notCode: ["บัตร", "โทรศัพท์", "เบอร์", "รหัสไปรษณีย์", "คูปอง", "ส่วนลด", "ของขวัญ", "เชิญ", "กู้คืน", "สำรอง"],
  cardNumber: ["เลขบัตร"],
  cardCode: ["รหัสความปลอดภัย"],
  cardExpiry: ["หมดอายุ"],
  month: ["เดือน"],
  year: ["ปี"],
  cardHolder: ["ชื่อบนบัตร", "ผู้ถือบัตร"],
  birthDate: ["วันเกิด"],
};
