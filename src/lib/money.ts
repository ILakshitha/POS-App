// Money is always an integer number of cents. These helpers are the only place
// that converts between cents and text. They never use floating-point maths.

export const DEFAULT_CURRENCY = "Rs";

function assertCents(cents: number): void {
  if (!Number.isSafeInteger(cents)) {
    throw new TypeError(`Money must be a whole number of cents, got ${cents}`);
  }
}

/** 125000 -> "1,250.00" (no currency). Negative: "-1,250.00". */
export function formatAmount(cents: number): string {
  assertCents(cents);
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const fraction = abs % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}.${String(fraction).padStart(2, "0")}`;
}

/** 125000 -> "1250.00": no grouping, for CSV files that spreadsheets read as numbers. */
export function formatPlainAmount(cents: number): string {
  return formatAmount(cents).replace(/,/g, "");
}

/** 125000 -> "Rs 1,250.00". Negative: "-Rs 1,250.00". */
export function formatMoney(cents: number, currency: string = DEFAULT_CURRENCY): string {
  const amount = formatAmount(cents);
  return amount.startsWith("-") ? `-${currency} ${amount.slice(1)}` : `${currency} ${amount}`;
}

// Optional sign, optional "Rs"/"Rs.", then digits (plain or correctly grouped
// with commas), then up to two decimal places.
const MONEY_PATTERN =
  /^([-+])?\s*(?:rs\.?\s*)?([-+])?\s*(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d{0,2}))?$/i;

/**
 * Parses text a person typed into cents, or returns null if it is not a valid
 * amount. Accepts "1250", "1,250.5", "Rs 1,250.00", "Rs.99", ".5", "-20".
 * Rejects more than two decimal places, badly placed commas and anything else.
 */
export function parseMoney(text: string): number | null {
  const match = MONEY_PATTERN.exec(text.trim());
  if (!match) return null;
  const [, sign1, sign2, wholeText, fractionText = ""] = match;
  if (sign1 && sign2) return null;
  const digits = wholeText.replace(/,/g, "");
  if (digits === "" && fractionText === "") return null;

  const whole = digits === "" ? 0 : Number(digits);
  const fraction = Number(fractionText.padEnd(2, "0"));
  const cents = whole * 100 + fraction;
  if (!Number.isSafeInteger(cents)) return null;

  const negative = (sign1 ?? sign2) === "-";
  return negative && cents !== 0 ? -cents : cents;
}
