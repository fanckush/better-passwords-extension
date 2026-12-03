// What a card number says: its network (for a card saved without one, by the issuer number ranges
// the networks publish, as far as telling cards apart in a list needs), and whether it's a card
// number at all.

const RANGES: [brand: string, test: RegExp][] = [
  ["Amex", /^3[47]/],
  ["Visa", /^4/],
  ["Mastercard", /^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/],
  ["Discover", /^(6011|65|64[4-9])/],
  ["Diners Club", /^3(0[0-5]|[68])/],
  ["JCB", /^35(2[89]|[3-8])/],
  ["UnionPay", /^62/],
  ["Maestro", /^(5[06-9]|6\d)/],
];

/** The network of a card number (digits only), if the number says. */
export function cardBrand(digits: string): string | undefined {
  if (digits.length < 4) return undefined;
  return RANGES.find(([, test]) => test.test(digits))?.[0];
}

/** Whether `digits` can be a card number: 12 to 19 digits that pass the Luhn check. */
export function isCardNumber(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}
