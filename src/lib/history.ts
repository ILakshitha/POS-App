// Past sales: the list, one sale's details, and voids and refunds
// (both admin only, saved by Rust commands in src-tauri/src/refunds.rs).

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import type { RefundLine, SaleMoney } from "./refund";
import type { DateRange } from "./reports";

export type SaleStatus = "completed" | "voided" | "refunded";

export type SaleListRow = {
  id: number;
  invoice_no: string;
  created_at: string;
  cashier: string;
  grand_total: number;
  status: SaleStatus;
  item_count: number;
  refunded: number;
};

export type SaleItemRow = {
  id: number;
  product_name: string;
  unit_price: number;
  qty: number;
  line_discount: number;
  line_total: number;
  refunded_qty: number;
};

export type PaymentRow = { method: string; amount: number; change_given: number; reference: string | null };

/** "credit" takes the refund off the customer's account (only for sales on credit). */
export type RefundMethod = "cash" | "card" | "credit";

export type RefundRow = {
  id: number;
  created_at: string;
  user_name: string;
  method: RefundMethod;
  amount: number;
  tax_amount: number;
  reason: string | null;
};

export type SaleDetail = {
  id: number;
  invoice_no: string;
  created_at: string;
  cashier: string;
  shift_id: number | null;
  subtotal: number;
  discount_total: number;
  tax_total: number;
  grand_total: number;
  status: SaleStatus;
  voided_at: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  /** The account the sale is on, if any. */
  customer_name: string | null;
  items: SaleItemRow[];
  payments: PaymentRow[];
  refunds: RefundRow[];
};

export const SALE_LIST_LIMIT = 200;

/** Labels for a sale's state, including part-refunded sales. */
export function saleStateLabel(status: SaleStatus, refunded: number): string | null {
  if (status === "voided") return "Voided";
  if (status === "refunded") return "Refunded";
  if (refunded > 0) return "Part refunded";
  return null;
}

/**
 * The search box matches part of an invoice number: "0012" or "20261218-0012".
 * Returns the LIKE pattern, or null for an empty search.
 */
export function invoiceSearchPattern(search: string): string | null {
  const text = search.trim().toUpperCase().replace(/[\\%_]/g, (c) => `\\${c}`);
  return text ? `%${text}%` : null;
}

export async function listSales(range: DateRange, search: string): Promise<SaleListRow[]> {
  const db = await getDb();
  const pattern = invoiceSearchPattern(search);
  // A search looks at every date; otherwise the chosen range.
  return db.select<SaleListRow[]>(
    `SELECT s.id, s.invoice_no, s.created_at, u.name AS cashier, s.grand_total, s.status,
            (SELECT COALESCE(SUM(qty), 0) FROM sale_items WHERE sale_id = s.id) AS item_count,
            (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE sale_id = s.id) AS refunded
     FROM sales s JOIN users u ON u.id = s.user_id
     WHERE ${pattern ? "s.invoice_no LIKE $3 ESCAPE '\\'" : "s.created_at >= $1 AND s.created_at < date($2, '+1 day')"}
     ORDER BY s.id DESC
     LIMIT ${SALE_LIST_LIMIT}`,
    pattern ? [range.from, range.to, pattern] : [range.from, range.to],
  );
}

export async function getSaleDetail(id: number): Promise<SaleDetail> {
  const db = await getDb();
  const [sale] = await db.select<Omit<SaleDetail, "items" | "payments" | "refunds">[]>(
    `SELECT s.id, s.invoice_no, s.created_at, u.name AS cashier, s.shift_id, s.subtotal, s.discount_total,
            s.tax_total, s.grand_total, s.status, s.voided_at, v.name AS voided_by_name, s.void_reason,
            c.name AS customer_name
     FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN users v ON v.id = s.voided_by
     LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.id = $1`,
    [id],
  );
  if (!sale) throw new Error("That sale no longer exists.");
  const items = await db.select<SaleItemRow[]>(
    `SELECT si.id, si.product_name, si.unit_price, si.qty, si.line_discount, si.line_total,
            COALESCE((SELECT SUM(qty) FROM refund_items WHERE sale_item_id = si.id), 0) AS refunded_qty
     FROM sale_items si WHERE si.sale_id = $1 ORDER BY si.id`,
    [id],
  );
  const payments = await db.select<PaymentRow[]>(
    "SELECT method, amount, change_given, reference FROM payments WHERE sale_id = $1 ORDER BY id",
    [id],
  );
  const refunds = await db.select<RefundRow[]>(
    `SELECT r.id, r.created_at, u.name AS user_name, r.method, r.amount, r.tax_amount, r.reason
     FROM refunds r JOIN users u ON u.id = r.user_id WHERE r.sale_id = $1 ORDER BY r.id`,
    [id],
  );
  return { ...sale, items, payments, refunds };
}

/** The figures the refund preview needs, in the same item order Rust uses. */
export function refundInputs(sale: SaleDetail): { money: SaleMoney; lines: RefundLine[] } {
  return {
    money: {
      subtotal: sale.subtotal,
      taxTotal: sale.tax_total,
      grandTotal: sale.grand_total,
      refunded: sale.refunds.reduce((sum, r) => sum + r.amount, 0),
      refundedTax: sale.refunds.reduce((sum, r) => sum + r.tax_amount, 0),
    },
    lines: sale.items.map((i) => ({ lineTotal: i.line_total, qty: i.qty, refundedQty: i.refunded_qty })),
  };
}

/** Cash the shop kept from a sale: cash handed over less change. What a void gives back. */
export function cashKept(payments: PaymentRow[]): number {
  return payments.reduce((sum, p) => sum + (p.method === "cash" ? p.amount - p.change_given : 0), 0);
}

/** The ways a sale's refund can be given, the usual one first. */
export function refundMethods(payments: PaymentRow[]): RefundMethod[] {
  if (payments.some((p) => p.method === "credit")) return ["credit", "cash", "card"];
  if (payments.length > 0 && payments.every((p) => p.method === "card")) return ["card", "cash"];
  return ["cash", "card"];
}

export function voidSale(saleId: number, reason: string): Promise<void> {
  return invoke("void_sale", { saleId, reason });
}

export type RefundResult = { refundId: number; amount: number; saleStatus: SaleStatus };

export function refundSale(args: {
  saleId: number;
  items: { saleItemId: number; qty: number }[];
  method: RefundMethod;
  reason: string;
  expectedAmount: number;
}): Promise<RefundResult> {
  return invoke<RefundResult>("refund_sale", { refund: args });
}
