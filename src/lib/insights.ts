// Owner insights: today's dashboard, the smart reorder list, dead stock and
// product performance (ABC). The calculations are pure functions; the queries
// below them read the database. Anything with cost prices comes from the
// admin-only Rust command `product_performance`. Money is in cents.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import { formatPlainAmount } from "./money";
import { formatMargin, localDate, marginBp } from "./reports";

// ---------- Dates ----------

/** Whole days from one "YYYY-MM-DD" (or "YYYY-MM-DD HH:MM:SS") to another. */
export function daysBetween(from: string, to: string): number {
  const utc = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

/** The date `days` after (or before, if negative) a "YYYY-MM-DD" date. */
export function addDays(day: string, days: number): string {
  return localDate(new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + days));
}

// ---------- Today dashboard ----------

export type DayFigures = {
  day: string;
  saleCount: number;
  /** Sales with tax, after discounts (voided sales left out). */
  sales: number;
  /** Refunds given that day. */
  refunds: number;
};

/** Average bill, rounded half up. 0 with no bills. */
export function averageBill(f: DayFigures): number {
  if (f.saleCount <= 0) return 0;
  return Math.floor((2 * f.sales + f.saleCount) / (2 * f.saleCount));
}

/** Change from `before` to `now` in basis points (1250 = +12.5%), or null when `before` is 0. */
export function changeBp(now: number, before: number): number | null {
  if (before === 0) return null;
  return marginBp(now - before, Math.abs(before));
}

/** 1250 -> "+12.5%", -300 -> "-3.0%", null (nothing to compare with) -> "—". */
export function formatChange(bp: number | null): string {
  if (bp === null) return "—";
  const sign = bp > 0 ? "+" : bp < 0 ? "-" : "";
  const tenths = Math.round(Math.abs(bp) / 10);
  return `${sign}${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

export async function dayFigures(day: string): Promise<DayFigures> {
  const db = await getDb();
  const [sales] = await db.select<{ sale_count: number; sales: number }[]>(
    `SELECT COUNT(*) AS sale_count, COALESCE(SUM(grand_total), 0) AS sales
     FROM sales WHERE status <> 'voided' AND created_at >= $1 AND created_at < date($1, '+1 day')`,
    [day],
  );
  const [refunds] = await db.select<{ refunds: number }[]>(
    `SELECT COALESCE(SUM(amount), 0) AS refunds FROM refunds WHERE created_at >= $1 AND created_at < date($1, '+1 day')`,
    [day],
  );
  return { day, saleCount: sales.sale_count, sales: sales.sales, refunds: refunds.refunds };
}

// ---------- Smart reorder list ----------

export type ReorderRow = {
  id: number;
  name: string;
  barcode: string | null;
  supplier: string | null;
  stock_qty: number;
  low_stock_at: number;
  /** Units sold in the window, less returns. */
  sold: number;
  /** When the product was added: a new product has had fewer days to sell. */
  created_at: string;
};

export type ReorderOptions = {
  /** Days of sales used to work out the speed. */
  windowDays: number;
  /** Days a delivery takes to arrive. */
  leadDays: number;
  /** Days of sales the order should last after it arrives. */
  coverDays: number;
};

export const DEFAULT_REORDER: ReorderOptions = { windowDays: 30, leadDays: 3, coverDays: 14 };

/** A new product's speed is averaged over at least this many days, so one busy first day does not look normal. */
const MIN_SPEED_DAYS = 7;

export type ReorderItem = ReorderRow & {
  /** Units sold per day (not money, so a fraction is fine). */
  perDay: number;
  /** Whole days until it runs out at this speed; null when it is not selling. */
  daysLeft: number | null;
  /** Units to order. */
  suggested: number;
};

export type ReorderGroup = { supplier: string | null; items: ReorderItem[]; units: number };

/**
 * Products to order, grouped by supplier. A product is on the list when its stock
 * will not last until a delivery arrives plus the cover period, or it is at or
 * below its low-stock alert. The suggestion brings stock up to that need (and
 * above the alert level).
 */
export function reorderList(rows: ReorderRow[], today: string, opts: ReorderOptions = DEFAULT_REORDER): ReorderGroup[] {
  const items: ReorderItem[] = [];
  for (const row of rows) {
    const age = daysBetween(row.created_at, today) + 1;
    const daysKnown = Math.min(Math.max(age, MIN_SPEED_DAYS, 1), opts.windowDays);
    const perDay = Math.max(row.sold, 0) / daysKnown;
    const stock = Math.max(row.stock_qty, 0);
    const daysLeft = perDay > 0 ? Math.floor(stock / perDay) : null;
    const need = Math.ceil(perDay * (opts.leadDays + opts.coverDays) - 1e-9);
    const low = row.stock_qty <= row.low_stock_at;
    if (row.stock_qty >= need && !low) continue;
    const target = Math.max(need, low ? row.low_stock_at + 1 : 0);
    const suggested = Math.max(target - row.stock_qty, 1);
    items.push({ ...row, perDay, daysLeft, suggested });
  }

  const groups = new Map<string | null, ReorderItem[]>();
  for (const item of items) {
    const list = groups.get(item.supplier) ?? [];
    list.push(item);
    groups.set(item.supplier, list);
  }
  const byUrgency = (a: ReorderItem, b: ReorderItem) =>
    (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.name.localeCompare(b.name);
  return [...groups.entries()]
    .map(([supplier, list]) => ({
      supplier,
      items: list.sort(byUrgency),
      units: list.reduce((n, i) => n + i.suggested, 0),
    }))
    .sort((a, b) => {
      if (a.supplier === null) return 1;
      if (b.supplier === null) return -1;
      return a.supplier.localeCompare(b.supplier, undefined, { sensitivity: "base" });
    });
}

/** 2.5 -> "2.5 a day", 0.25 -> "1.8 a week", 0 -> "Not selling". */
export function formatSpeed(perDay: number): string {
  if (perDay <= 0) return "Not selling";
  if (perDay >= 1) return `${(Math.round(perDay * 10) / 10).toString()} a day`;
  return `${(Math.round(perDay * 70) / 10).toString()} a week`;
}

export async function reorderData(windowDays = DEFAULT_REORDER.windowDays): Promise<ReorderRow[]> {
  const db = await getDb();
  return db.select<ReorderRow[]>(
    `SELECT p.id, p.name, p.barcode, p.supplier, p.stock_qty, p.low_stock_at, p.created_at,
            COALESCE((
              SELECT SUM(-m.change_qty) FROM stock_movements m
              WHERE m.product_id = p.id AND m.reason IN ('sale', 'return', 'void')
                AND m.created_at >= datetime('now', 'localtime', $1)
            ), 0) AS sold
     FROM products p
     WHERE p.is_active = 1`,
    [`-${Math.trunc(windowDays)} days`],
  );
}

// ---------- Product performance and dead stock (admin only) ----------

export type ProductPerformance = {
  productId: number;
  name: string;
  barcode: string | null;
  category: string | null;
  supplier: string | null;
  isActive: boolean;
  stockQty: number;
  costPrice: number;
  qtySold: number;
  revenue: number;
  cost: number;
  profit: number;
  marginBp: number | null;
  lastSoldAt: string | null;
  createdAt: string;
};

export function productPerformance(from: string, to: string): Promise<ProductPerformance[]> {
  return getDb().then(() => invoke<ProductPerformance[]>("product_performance", { from, to }));
}

export type AbcClass = "A" | "B" | "C";
export type AbcItem = ProductPerformance & { abc: AbcClass; /** Share of total profit, basis points. */ shareBp: number };

/**
 * ABC analysis by profit: products sorted by profit, A are those making the first
 * 80% of the profit, B the next 15%, C the rest (and anything making no profit).
 * Only products sold in the period are included.
 */
export function abcAnalysis(rows: ProductPerformance[]): AbcItem[] {
  const sold = rows.filter((r) => r.qtySold > 0 || r.profit !== 0).sort((a, b) => b.profit - a.profit || a.name.localeCompare(b.name));
  const total = sold.reduce((t, r) => t + Math.max(r.profit, 0), 0);
  let before = 0;
  return sold.map((r) => {
    const share = r.profit > 0 && total > 0 ? r.profit / total : 0;
    const abc: AbcClass = r.profit <= 0 || total === 0 ? "C" : before < 0.8 - 1e-9 ? "A" : before < 0.95 - 1e-9 ? "B" : "C";
    before += share;
    return { ...r, abc, shareBp: r.profit > 0 && total > 0 ? (marginBp(r.profit, total) ?? 0) : 0 };
  });
}

export type DeadStockItem = ProductPerformance & {
  /** Days since the last sale, or since it was added if never sold. */
  idleDays: number;
  neverSold: boolean;
  /** Stock at cost: the money tied up. */
  tiedUp: number;
};

/** In-stock products with no sale for at least `days` days, most money tied up first. */
export function deadStock(rows: ProductPerformance[], today: string, days: number): DeadStockItem[] {
  return rows
    .filter((r) => r.stockQty > 0)
    .map((r) => ({
      ...r,
      idleDays: daysBetween(r.lastSoldAt ?? r.createdAt, today),
      neverSold: r.lastSoldAt === null,
      tiedUp: r.stockQty * r.costPrice,
    }))
    .filter((r) => r.idleDays >= days)
    .sort((a, b) => b.tiedUp - a.tiedUp || b.idleDays - a.idleDays || a.name.localeCompare(b.name));
}

// ---------- CSV ----------

const money = formatPlainAmount;

export function reorderCsvRows(groups: ReorderGroup[]): string[][] {
  return [
    ["Supplier", "Product", "Barcode", "In stock", "Sold a day", "Days left", "Order"],
    ...groups.flatMap((g) =>
      g.items.map((i) => [
        g.supplier ?? "No supplier",
        i.name,
        i.barcode ?? "",
        String(i.stock_qty),
        (Math.round(i.perDay * 100) / 100).toString(),
        i.daysLeft === null ? "" : String(i.daysLeft),
        String(i.suggested),
      ]),
    ),
  ];
}

export function abcCsvRows(items: AbcItem[]): string[][] {
  return [
    ["Class", "Product", "Category", "Units sold", "Revenue (no tax)", "Cost", "Profit", "Margin", "Share of profit"],
    ...items.map((i) => [
      i.abc,
      i.name,
      i.category ?? "",
      String(i.qtySold),
      money(i.revenue),
      money(i.cost),
      money(i.profit),
      formatMargin(i.marginBp),
      formatMargin(i.shareBp),
    ]),
  ];
}

export function deadStockCsvRows(items: DeadStockItem[]): string[][] {
  return [
    ["Product", "Barcode", "Supplier", "In stock", "Cost each", "Money tied up", "Last sold", "Days without a sale"],
    ...items.map((i) => [
      i.name,
      i.barcode ?? "",
      i.supplier ?? "",
      String(i.stockQty),
      money(i.costPrice),
      money(i.tiedUp),
      i.lastSoldAt ? i.lastSoldAt.slice(0, 10) : "Never",
      String(i.idleDays),
    ]),
  ];
}
