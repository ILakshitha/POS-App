// Bills put on hold, stored in the `held_bills` table so they survive a restart.

import { getDb } from "./db";
import { parseCartJson, type Cart } from "./cart";
import type { Product } from "./catalog";

export type HeldBill = { id: number; label: string; item_count: number; total: number; created_at: string };

export async function listHeldBills(): Promise<HeldBill[]> {
  const db = await getDb();
  return db.select<HeldBill[]>("SELECT id, label, item_count, total, created_at FROM held_bills ORDER BY id");
}

export async function holdBill(args: { cart: Cart; label: string; itemCount: number; total: number; userId: number | null }) {
  const db = await getDb();
  await db.execute(
    "INSERT INTO held_bills (label, cart_json, item_count, total, user_id) VALUES ($1, $2, $3, $4, $5)",
    [args.label.trim() || defaultHoldLabel(), JSON.stringify(args.cart), args.itemCount, args.total, args.userId],
  );
}

/** Reads a held bill and removes it from the held list. */
export async function takeHeldBill(id: number): Promise<Cart> {
  const db = await getDb();
  const rows = await db.select<{ cart_json: string }[]>("SELECT cart_json FROM held_bills WHERE id = $1", [id]);
  if (!rows[0]) throw new Error("That held bill is no longer there.");
  const cart = parseCartJson(rows[0].cart_json);
  if (!cart) throw new Error("That held bill could not be read.");
  await db.execute("DELETE FROM held_bills WHERE id = $1", [id]);
  return cart;
}

export async function deleteHeldBill(id: number): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM held_bills WHERE id = $1", [id]);
}

/** The active products with these ids, to refresh a recalled bill. */
export async function activeProductsById(ids: number[]): Promise<Map<number, Product>> {
  if (ids.length === 0) return new Map();
  const db = await getDb();
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db.select<Product[]>(
    `SELECT id, barcode, name, category_id, NULL AS category_name, cost_price, sell_price, stock_qty, low_stock_at, supplier, is_active
     FROM products WHERE is_active = 1 AND id IN (${placeholders})`,
    ids,
  );
  return new Map(rows.map((p) => [p.id, p]));
}

export function defaultHoldLabel(now = new Date()): string {
  return `Bill at ${now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}
