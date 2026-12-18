import { describe, expect, it } from "vitest";
import { cashKept, invoiceSearchPattern, refundInputs, refundMethods, saleStateLabel, type SaleDetail } from "./history";

describe("refundMethods", () => {
  const pay = (method: string, amount = 100) => ({ method, amount, change_given: 0, reference: null });
  it("offers the account first for sales on credit", () => {
    expect(refundMethods([pay("cash"), pay("credit")])).toEqual(["credit", "cash", "card"]);
  });
  it("offers card first when the sale was all card", () => {
    expect(refundMethods([pay("card")])).toEqual(["card", "cash"]);
    expect(refundMethods([pay("card"), pay("cash")])).toEqual(["cash", "card"]);
    expect(refundMethods([])).toEqual(["cash", "card"]);
  });
});

describe("cashKept", () => {
  it("is cash handed over less change, ignoring card", () => {
    expect(
      cashKept([
        { method: "cash", amount: 50000, change_given: 3000, reference: null },
        { method: "card", amount: 30000, change_given: 0, reference: "1" },
      ]),
    ).toBe(47000);
    expect(cashKept([])).toBe(0);
  });
});

describe("saleStateLabel", () => {
  it("labels voided, refunded and part-refunded sales", () => {
    expect(saleStateLabel("voided", 0)).toBe("Voided");
    expect(saleStateLabel("refunded", 500)).toBe("Refunded");
    expect(saleStateLabel("completed", 100)).toBe("Part refunded");
    expect(saleStateLabel("completed", 0)).toBeNull();
  });
});

describe("invoiceSearchPattern", () => {
  it("matches part of an invoice number, any case", () => {
    expect(invoiceSearchPattern(" inv-2026 ")).toBe("%INV-2026%");
    expect(invoiceSearchPattern("0012")).toBe("%0012%");
  });
  it("escapes LIKE wildcards", () => {
    expect(invoiceSearchPattern("5%_")).toBe("%5\\%\\_%");
  });
  it("is null when empty", () => {
    expect(invoiceSearchPattern("   ")).toBeNull();
  });
});

describe("refundInputs", () => {
  it("adds up earlier refunds and keeps the item order", () => {
    const sale = {
      subtotal: 50000,
      tax_total: 0,
      grand_total: 45000,
      items: [
        { id: 7, product_name: "A", unit_price: 10000, qty: 3, line_discount: 0, line_total: 30000, refunded_qty: 1 },
        { id: 8, product_name: "B", unit_price: 20000, qty: 1, line_discount: 0, line_total: 20000, refunded_qty: 0 },
      ],
      refunds: [
        { id: 1, created_at: "", user_name: "", method: "cash", amount: 9000, tax_amount: 0, reason: null },
      ],
    } as unknown as SaleDetail;
    expect(refundInputs(sale)).toEqual({
      money: { subtotal: 50000, taxTotal: 0, grandTotal: 45000, refunded: 9000, refundedTax: 0 },
      lines: [
        { lineTotal: 30000, qty: 3, refundedQty: 1 },
        { lineTotal: 20000, qty: 1, refundedQty: 0 },
      ],
    });
  });
});
