// The refund preview. Same rules as `split_refund` in src-tauri/src/refunds.rs,
// which works the amount out again and refuses the refund if they differ.

export type RefundLine = {
  /** unit price x qty - line discount, cents. */
  lineTotal: number;
  qty: number;
  /** Units already refunded. */
  refundedQty: number;
};

export type SaleMoney = {
  subtotal: number;
  taxTotal: number;
  grandTotal: number;
  /** Sum of earlier refunds, and their tax. */
  refunded: number;
  refundedTax: number;
};

export type RefundSplit =
  | { ok: true; amounts: number[]; total: number; tax: number; completesSale: boolean }
  | { ok: false; error: string };

/** a * b / c rounded half up, for non-negative values. BigInt so large sums stay exact. */
function mulDivRound(a: number, b: number, c: number): number {
  const [x, y, z] = [BigInt(a), BigInt(b), BigInt(c)];
  return Number((2n * x * y + z) / (2n * z));
}

/**
 * What to give back for `qty[i]` more units of each line: each unit's share of
 * what the customer paid, after discounts and with tax. The refund that empties
 * the sale gives back exactly what is left.
 */
export function splitRefund(sale: SaleMoney, lines: RefundLine[], qty: number[]): RefundSplit {
  if (qty.length !== lines.length) return { ok: false, error: "The refund does not match the sale's items." };
  for (let i = 0; i < lines.length; i++) {
    const k = qty[i];
    if (!Number.isInteger(k) || k < 0 || k > lines[i].qty - lines[i].refundedQty) {
      return { ok: false, error: "You cannot refund more than was sold." };
    }
  }
  if (qty.every((k) => k === 0)) return { ok: false, error: "Choose at least one item to refund." };

  const amounts = lines.map((line, i) =>
    qty[i] === 0 || sale.subtotal <= 0 ? 0 : mulDivRound(line.lineTotal * qty[i], sale.grandTotal, line.qty * sale.subtotal),
  );
  const remaining = sale.grandTotal - sale.refunded;
  const completesSale = lines.every((line, i) => line.refundedQty + qty[i] === line.qty);
  const sum = amounts.reduce((a, b) => a + b, 0);
  const total = completesSale ? remaining : Math.min(sum, remaining);
  let last = -1;
  qty.forEach((k, i) => {
    if (k > 0) last = i;
  });
  if (last >= 0) amounts[last] += total - sum;

  const taxLeft = sale.taxTotal - sale.refundedTax;
  const tax = completesSale
    ? taxLeft
    : sale.grandTotal > 0
      ? Math.min(mulDivRound(total, sale.taxTotal, sale.grandTotal), taxLeft)
      : 0;

  return { ok: true, amounts, total, tax, completesSale };
}
