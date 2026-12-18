// The bill being rung up, as pure functions. Every function returns a new cart
// and never changes the one it is given. All money is integer cents.

import { formatMoney, parseMoney } from "./money";

export type CartLine = {
  productId: number;
  name: string;
  barcode: string | null;
  unitPrice: number; // cents, the price when added
  qty: number; // whole number, 1 or more
  lineDiscount: number; // cents off this line, 0..unitPrice * qty
  stockQty: number; // stock when added, used only for a warning
};

export type Cart = {
  lines: CartLine[];
  billDiscount: number; // cents off the whole bill
};

export type CartTotals = {
  itemCount: number; // total quantity
  grossTotal: number; // before any discount
  lineDiscountTotal: number;
  subtotal: number; // after line discounts (sales.subtotal)
  billDiscount: number; // applied bill discount, never more than subtotal (sales.discount_total)
  taxTotal: number; // added on top (sales.tax_total)
  grandTotal: number; // what the customer pays (sales.grand_total)
};

export type CartProduct = {
  id: number;
  name: string;
  barcode: string | null;
  sell_price: number;
  stock_qty: number;
};

export const EMPTY_CART: Cart = { lines: [], billDiscount: 0 };

export const MAX_LINE_QTY = 9999;

function assertWhole(n: number, what: string, min = 0): void {
  if (!Number.isSafeInteger(n) || n < min) throw new RangeError(`${what} must be a whole number of at least ${min}, got ${n}`);
}

export function lineGross(line: CartLine): number {
  return line.unitPrice * line.qty;
}

export function lineTotal(line: CartLine): number {
  return lineGross(line) - line.lineDiscount;
}

/** Adds a product. Adding one already in the cart increases its quantity. */
export function addItem(cart: Cart, product: CartProduct, qty = 1): Cart {
  assertWhole(qty, "Quantity", 1);
  const existing = cart.lines.find((l) => l.productId === product.id);
  if (existing) return changeQty(cart, product.id, existing.qty + qty);
  const line: CartLine = {
    productId: product.id,
    name: product.name,
    barcode: product.barcode,
    unitPrice: product.sell_price,
    qty: Math.min(qty, MAX_LINE_QTY),
    lineDiscount: 0,
    stockQty: product.stock_qty,
  };
  return { ...cart, lines: [...cart.lines, line] };
}

/** Sets a line's quantity. 0 removes the line. A line discount larger than the new line total is reduced. */
export function changeQty(cart: Cart, productId: number, qty: number): Cart {
  assertWhole(qty, "Quantity");
  if (qty === 0) return removeLine(cart, productId);
  const capped = Math.min(qty, MAX_LINE_QTY);
  return {
    ...cart,
    lines: cart.lines.map((l) =>
      l.productId === productId ? { ...l, qty: capped, lineDiscount: Math.min(l.lineDiscount, l.unitPrice * capped) } : l,
    ),
  };
}

export function removeLine(cart: Cart, productId: number): Cart {
  return { ...cart, lines: cart.lines.filter((l) => l.productId !== productId) };
}

/** Sets the discount on one line, in cents. It cannot be more than the line's value. */
export function setLineDiscount(cart: Cart, productId: number, discount: number): Cart {
  assertWhole(discount, "Discount");
  const line = cart.lines.find((l) => l.productId === productId);
  if (!line) return cart;
  if (discount > lineGross(line)) throw new RangeError("A line discount cannot be more than the line total.");
  return { ...cart, lines: cart.lines.map((l) => (l.productId === productId ? { ...l, lineDiscount: discount } : l)) };
}

/** Sets the discount on the whole bill, in cents. Totals never let it exceed the subtotal. */
export function setBillDiscount(cart: Cart, discount: number): Cart {
  assertWhole(discount, "Discount");
  return { ...cart, billDiscount: discount };
}

/** `basis points` of an amount, rounded half up: percentOf(1250, 1000) = 125 (10%). */
export function percentOf(cents: number, basisPoints: number): number {
  assertWhole(cents, "Amount");
  assertWhole(basisPoints, "Rate");
  return Math.floor((cents * basisPoints + 5000) / 10000);
}

/**
 * Reads a discount the cashier typed: "50" or "50.00" is an amount, "10%" is a
 * percentage of `base`. Returns cents, or null if invalid or more than `base`.
 */
export function parseDiscount(text: string, base: number): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  let cents: number | null;
  if (trimmed.endsWith("%")) {
    const match = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%$/.exec(trimmed);
    if (!match) return null;
    const basisPoints = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
    if (basisPoints > 10000) return null;
    cents = percentOf(base, basisPoints);
  } else {
    cents = parseMoney(trimmed);
  }
  if (cents === null || cents < 0 || cents > base) return null;
  return cents;
}

/** Totals for the bill. Tax, if any, is added on top of the discounted subtotal. */
export function cartTotals(cart: Cart, taxRateBp = 0): CartTotals {
  let itemCount = 0;
  let grossTotal = 0;
  let lineDiscountTotal = 0;
  for (const line of cart.lines) {
    itemCount += line.qty;
    grossTotal += lineGross(line);
    lineDiscountTotal += line.lineDiscount;
  }
  const subtotal = grossTotal - lineDiscountTotal;
  const billDiscount = Math.min(cart.billDiscount, subtotal);
  const taxTotal = percentOf(subtotal - billDiscount, taxRateBp);
  return {
    itemCount,
    grossTotal,
    lineDiscountTotal,
    subtotal,
    billDiscount,
    taxTotal,
    grandTotal: subtotal - billDiscount + taxTotal,
  };
}

// ---------- Payment ----------

/** "credit" puts the amount on a customer's account (credit book). */
export type PaymentMethod = "cash" | "card" | "credit";

export type Payment = {
  method: PaymentMethod;
  amount: number; // cents. For cash, what the customer handed over.
  reference?: string; // card slip number
};

export type PaymentSummary = {
  paid: number;
  remaining: number; // still to pay, 0 when fully paid
  change: number; // cash to give back
  canComplete: boolean;
  error: string | null;
};

/**
 * Checks payments against the bill. Only cash can give change: card and credit
 * payments must not add up to more than the bill.
 */
export function summarisePayments(grandTotal: number, payments: Payment[]): PaymentSummary {
  assertWhole(grandTotal, "Total");
  let cash = 0;
  let other = 0;
  for (const p of payments) {
    assertWhole(p.amount, "Payment");
    if (p.method === "cash") cash += p.amount;
    else other += p.amount;
  }
  const paid = cash + other;
  const remaining = Math.max(0, grandTotal - paid);
  const change = Math.max(0, paid - grandTotal);

  let error: string | null = null;
  if (other > grandTotal) error = "Card and credit payments cannot be more than the bill.";
  else if (payments.some((p) => p.amount === 0)) error = "Remove payments of zero.";

  return { paid, remaining, change: error ? 0 : change, canComplete: error === null && remaining === 0, error };
}

export type PaymentMode = "cash" | "card" | "split" | "credit";

/**
 * Turns what was typed in the payment dialog into payments. Card pays the whole
 * bill; split is card + cash; credit is any cash paid now with the rest on the
 * customer's account. Empty or invalid amounts count as nothing.
 */
export function buildPayments(
  mode: PaymentMode,
  total: number,
  typed: { cash: string; card: string; reference: string },
): Payment[] {
  const amount = (text: string) => Math.max(parseMoney(text) ?? 0, 0);
  const reference = typed.reference.trim() || undefined;
  if (mode === "card") return [{ method: "card", amount: total, reference }];
  if (mode === "credit") {
    const paidNow = Math.min(amount(typed.cash), total);
    const payments: Payment[] = [];
    if (paidNow > 0) payments.push({ method: "cash", amount: paidNow });
    if (total - paidNow > 0) payments.push({ method: "credit", amount: total - paidNow });
    return payments;
  }
  const payments: Payment[] = [];
  const card = mode === "split" ? amount(typed.card) : 0;
  const cash = amount(typed.cash);
  if (card > 0) payments.push({ method: "card", amount: card, reference });
  if (cash > 0) payments.push({ method: "cash", amount: cash });
  return payments;
}

/** Change for a cash-only bill. */
export function changeDue(grandTotal: number, cashTendered: number): number {
  return summarisePayments(grandTotal, [{ method: "cash", amount: cashTendered }]).change;
}

/** Quick cash buttons: the exact amount, then the next round notes above it. */
export function quickCashAmounts(due: number): number[] {
  assertWhole(due, "Amount");
  const amounts = new Set<number>([due]);
  for (const note of [10000, 50000, 100000, 500000]) {
    // Rs 100, 500, 1,000, 5,000
    const rounded = Math.ceil(due / note) * note;
    if (rounded > due) amounts.add(rounded);
  }
  return [...amounts].sort((a, b) => a - b).slice(0, 4);
}

// ---------- Held bills ----------

/**
 * Brings a recalled bill up to date with the products as they are now.
 * `latest` holds the current product for each id, or nothing if it is no
 * longer sold. Returns the updated cart and a note for each change.
 */
export function refreshCart(
  cart: Cart,
  latest: Map<number, CartProduct>,
  currency?: string,
): { cart: Cart; changes: string[] } {
  const changes: string[] = [];
  const lines: CartLine[] = [];
  for (const line of cart.lines) {
    const product = latest.get(line.productId);
    if (!product) {
      changes.push(`${line.name} is no longer sold and was removed.`);
      continue;
    }
    let next: CartLine = { ...line, name: product.name, barcode: product.barcode, stockQty: product.stock_qty };
    if (product.sell_price !== line.unitPrice) {
      changes.push(
        `${product.name}: price changed from ${formatMoney(line.unitPrice, currency)} to ${formatMoney(product.sell_price, currency)}.`,
      );
      next = { ...next, unitPrice: product.sell_price };
    }
    if (next.lineDiscount > lineGross(next)) {
      changes.push(`${product.name}: discount reduced to fit the new price.`);
      next = { ...next, lineDiscount: lineGross(next) };
    }
    lines.push(next);
  }
  return { cart: { ...cart, lines }, changes };
}

/** Reads a cart saved as JSON, or returns null if it is not a valid cart. */
export function parseCartJson(json: string): Cart | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const isWhole = (n: unknown, min = 0) => typeof n === "number" && Number.isSafeInteger(n) && n >= min;
  if (typeof value !== "object" || value === null) return null;
  const { lines, billDiscount } = value as Partial<Cart>;
  if (!Array.isArray(lines) || !isWhole(billDiscount)) return null;
  const valid = lines.every(
    (l: Partial<CartLine>) =>
      isWhole(l.productId, 1) &&
      typeof l.name === "string" &&
      (l.barcode === null || typeof l.barcode === "string") &&
      isWhole(l.unitPrice) &&
      isWhole(l.qty, 1) &&
      isWhole(l.lineDiscount) &&
      typeof l.stockQty === "number",
  );
  return valid ? { lines: lines as CartLine[], billDiscount: billDiscount as number } : null;
}
