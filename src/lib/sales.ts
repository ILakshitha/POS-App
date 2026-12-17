// Saving sales. The whole sale is written in one transaction by the Rust
// command `complete_sale` (src-tauri/src/sales.rs), which re-checks prices and totals.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import type { Cart, Payment } from "./cart";

export type SaleResult = { saleId: number; invoiceNo: string; grandTotal: number; change: number };

export async function completeSale(args: {
  userId: number;
  shiftId: number | null;
  cart: Cart;
  payments: Payment[];
  expectedTotal: number;
}): Promise<SaleResult> {
  await getDb();
  return invoke<SaleResult>("complete_sale", {
    sale: {
      userId: args.userId,
      shiftId: args.shiftId,
      lines: args.cart.lines.map((l) => ({
        productId: l.productId,
        qty: l.qty,
        unitPrice: l.unitPrice,
        lineDiscount: l.lineDiscount,
      })),
      billDiscount: args.cart.billDiscount,
      payments: args.payments.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference ?? null })),
      expectedTotal: args.expectedTotal,
    },
  });
}

/**
 * The user sales are recorded against until PIN login exists (Phase 4):
 * the first active admin, which is the "Owner" placeholder from migration 002.
 */
export async function getDefaultSellerId(): Promise<number> {
  const db = await getDb();
  const rows = await db.select<{ id: number }[]>(
    "SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ORDER BY id LIMIT 1",
  );
  if (!rows[0]) throw new Error("No active admin user exists.");
  return rows[0].id;
}
