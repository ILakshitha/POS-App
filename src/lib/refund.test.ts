import { describe, expect, it } from "vitest";
import { splitRefund, type RefundLine, type SaleMoney } from "./refund";

// Same cases as the Rust tests in src-tauri/src/refunds.rs.
const line = (lineTotal: number, qty: number, refundedQty: number): RefundLine => ({ lineTotal, qty, refundedQty });
const money = (subtotal: number, taxTotal: number, grandTotal: number): SaleMoney => ({
  subtotal,
  taxTotal,
  grandTotal,
  refunded: 0,
  refundedTax: 0,
});

function ok(split: ReturnType<typeof splitRefund>) {
  if (!split.ok) throw new Error(split.error);
  return split;
}

describe("splitRefund", () => {
  const lines = [line(30000, 3, 0), line(20000, 1, 0)];

  it("refunds a unit's share", () => {
    expect(splitRefund(money(50000, 0, 50000), lines, [1, 0])).toEqual({
      ok: true,
      amounts: [10000, 0],
      total: 10000,
      tax: 0,
      completesSale: false,
    });
  });

  it("shares out the bill discount and tax", () => {
    expect(ok(splitRefund(money(50000, 0, 45000), lines, [1, 0])).total).toBe(9000);
    const taxed = ok(splitRefund(money(50000, 8100, 53100), lines, [0, 1]));
    expect(taxed.total).toBe(21240);
    expect(taxed.tax).toBe(3240);
  });

  it("gives back exactly what is left on the last refund", () => {
    const sale = money(300, 0, 299);
    const first = ok(splitRefund(sale, [line(300, 3, 0)], [1]));
    expect(first.total).toBe(100);
    const second = ok(splitRefund({ ...sale, refunded: 100 }, [line(300, 3, 1)], [1]));
    const last = ok(splitRefund({ ...sale, refunded: 100 + second.total }, [line(300, 3, 2)], [1]));
    expect(last.completesSale).toBe(true);
    expect(first.total + second.total + last.total).toBe(299);

    const all = ok(splitRefund(money(50000, 8100, 53100), lines, [3, 1]));
    expect([all.total, all.tax, all.completesSale]).toEqual([53100, 8100, true]);
    expect(all.amounts.reduce((a, b) => a + b, 0)).toBe(53100);
  });

  it("refuses impossible refunds", () => {
    const partly = [line(30000, 3, 1), line(20000, 1, 0)];
    expect(splitRefund(money(50000, 0, 50000), partly, [3, 0]).ok).toBe(false);
    expect(splitRefund(money(50000, 0, 50000), partly, [0, 0]).ok).toBe(false);
    expect(splitRefund(money(50000, 0, 50000), partly, [-1, 1]).ok).toBe(false);
    expect(splitRefund(money(50000, 0, 50000), partly, [1.5, 0]).ok).toBe(false);
    expect(splitRefund(money(50000, 0, 50000), partly, [1]).ok).toBe(false);
  });

  it("handles free sales and large amounts", () => {
    const free = ok(splitRefund(money(0, 0, 0), [line(0, 2, 0)], [2]));
    expect([free.total, free.completesSale]).toEqual([0, true]);
    const big = ok(splitRefund(money(9_000_000_000, 0, 9_000_000_000), [line(9_000_000_000, 9999, 0)], [9998]));
    expect(big.total).toBe(8_999_099_910);
  });
});
