// Saving sales. The whole sale is written in one transaction by the Rust
// command `complete_sale` (src-tauri/src/sales.rs), which re-checks prices and totals.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import type { Cart, Payment } from "./cart";

export type SaleResult = { saleId: number; invoiceNo: string; grandTotal: number; change: number };

/** Saves the sale for the logged-in user in the open shift (both taken from the Rust session). */
export async function completeSale(args: {
  cart: Cart;
  payments: Payment[];
  expectedTotal: number;
  /** The account credit goes on. */
  customerId?: number | null;
}): Promise<SaleResult> {
  await getDb();
  return invoke<SaleResult>("complete_sale", {
    sale: {
      lines: args.cart.lines.map((l) => ({
        productId: l.productId,
        qty: l.qty,
        unitPrice: l.unitPrice,
        lineDiscount: l.lineDiscount,
      })),
      billDiscount: args.cart.billDiscount,
      payments: args.payments.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference ?? null })),
      expectedTotal: args.expectedTotal,
      customerId: args.customerId ?? null,
    },
  });
}
