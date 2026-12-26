import type { Lexicon } from "./index.ts";

/**
 * Korean. "이름" alone is a person's name, but "사용자 이름" is a username. "사번" is an employee
 * number, which staff sign in with, but "회사번호" is a company's number.
 */
export const ko: Lexicon = {
  username: ["아이디", "사용자", "계정", "(?<![가-힣])사번"],
  email: ["이메일"],
  password: ["비밀번호", "암호"],
  signUp: ["가입", "계정 (만들기|생성)"],
  signIn: ["로그인"],
  optional: ["선택 ?사항", "[(]선택[)]"],
  personName: ["성명", "(?<!사용자 )이름"],
  newsletter: ["뉴스레터", "구독"],
  passwordReset: ["비밀번호 (찾기|재설정)", "잊으셨", "잊어버"],
  search: ["검색"],
  oneTimeCode: ["인증 (번호|코드)", "확인 코드", "보안 코드", "일회용", "2단계", "(2차|이중) 인증"],
  maybeCode: ["코드"],
  notCode: [
    "카드",
    "전화 번호",
    "휴대폰 번호",
    "우편 번호",
    "쿠폰",
    "할인",
    "초대",
    "추천",
    "자동입력 방지",
    "복구",
    "백업",
  ],
  cardNumber: ["카드 번호"],
  cardCode: ["보안 코드"],
  cardExpiry: ["유효 기간", "만료"],
  month: ["(?<![가-힣])월(?![가-힣])"],
  year: ["(?<![가-힣])년(?![가-힣])"],
  cardHolder: ["소유자", "카드 명의"],
  birthDate: ["생년월일", "생일"],
};
