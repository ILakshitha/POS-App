// Reports. Sales and best sellers have no cost prices, so they are read here. Profit is admin only and comes from the Rust command `profit_report`,
// which checks the role. All amounts are cents.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import { formatPlainAmount } from "./money";

// ---------- Dates ----------

/** A Date as local "YYYY-MM-DD". */
export function localDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export type RangePreset = "today" | "yesterday" | "7days" | "30days" | "month" | "lastMonth";
export type DateRange = { from: string; to: string };

export const RANGE_PRESETS: { preset: RangePreset; label: string }[] = [
  { preset: "today", label: "Today" },
  { preset: "yesterday", label: "Yesterday" },
  { preset: "7days", label: "Last 7 days" },
  { preset: "30days", label: "Last 30 days" },
  { preset: "month", label: "This month" },
  { preset: "lastMonth", label: "Last month" },
];

/** The dates a preset covers, counting `today` as day one. */
export function rangeFor(preset: RangePreset, today: Date): DateRange {
  const y = today.getFullYear();
  const m = today.getMonth();
  const d = today.getDate();
  const day = (offset: number) => localDate(new Date(y, m, d + offset));
  switch (preset) {
    case "today":
      return { from: day(0), to: day(0) };
    case "yesterday":
      return { from: day(-1), to: day(-1) };
    case "7days":
      return { from: day(-6), to: day(0) };
    case "30days":
      return { from: day(-29), to: day(0) };
    case "month":
      return { from: localDate(new Date(y, m, 1)), to: day(0) };
    case "lastMonth":
      return { from: localDate(new Date(y, m - 1, 1)), to: localDate(new Date(y, m, 0)) };
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An error message for a custom range, or null if it is fine. */
export function rangeError(range: DateRange): string | null {
  if (!DATE.test(range.from) || !DATE.test(range.to)) return "Choose both dates.";
  if (range.from > range.to) return "The start date is after the end date.";
  return null;
}

// ---------- Sales by day ----------

export type SalesDay = {
  day: string;
  saleCount: number;
  /** Sales total with tax, after discounts. */
  sales: number;
  /** Cash kept (handed over less change) and card. */
  cash: number;
  card: number;
  /** Put on customer accounts. */
  credit: number;
  /** Refunds given that day, for sales of any day. */
  refunds: number;
  /** sales - refunds */
  net: number;
};

type SalesRow = { day: string; sale_count: number; sales: number; cash: number; card: number; credit?: number };
type RefundRow = { day: string; refunds: number };

/** One row per day, oldest first. Days with only refunds are included. */
export function mergeSalesDays(sales: SalesRow[], refunds: RefundRow[]): SalesDay[] {
  const days = new Map<string, SalesDay>();
  const at = (day: string) => {
    let row = days.get(day);
    if (!row) {
      row = { day, saleCount: 0, sales: 0, cash: 0, card: 0, credit: 0, refunds: 0, net: 0 };
      days.set(day, row);
    }
    return row;
  };
  for (const s of sales) {
    const row = at(s.day);
    row.saleCount += s.sale_count;
    row.sales += s.sales;
    row.cash += s.cash;
    row.card += s.card;
    row.credit += s.credit ?? 0;
  }
  for (const r of refunds) at(r.day).refunds += r.refunds;
  return [...days.values()]
    .map((row) => ({ ...row, net: row.sales - row.refunds }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** Column totals of a report. `day` becomes "Total". */
export function totalSalesDays(days: SalesDay[]): SalesDay {
  const total: SalesDay = { day: "Total", saleCount: 0, sales: 0, cash: 0, card: 0, credit: 0, refunds: 0, net: 0 };
  for (const d of days) {
    total.saleCount += d.saleCount;
    total.sales += d.sales;
    total.cash += d.cash;
    total.card += d.card;
    total.credit += d.credit;
    total.refunds += d.refunds;
    total.net += d.net;
  }
  return total;
}

// created_at is local time "YYYY-MM-DD HH:MM:SS": compared as text, so the index is used.
const IN_RANGE = (col: string) => `${col} >= $1 AND ${col} < date($2, '+1 day')`;

export async function salesByDay(range: DateRange): Promise<SalesDay[]> {
  const db = await getDb();
  const sales = await db.select<SalesRow[]>(
    `SELECT substr(s.created_at, 1, 10) AS day,
            COUNT(*) AS sale_count,
            SUM(s.grand_total) AS sales,
            COALESCE(SUM(p.cash), 0) AS cash,
            COALESCE(SUM(p.card), 0) AS card,
            COALESCE(SUM(p.credit), 0) AS credit
     FROM sales s
     LEFT JOIN (
       SELECT sale_id,
              SUM(CASE WHEN method = 'cash' THEN amount - change_given ELSE 0 END) AS cash,
              SUM(CASE WHEN method = 'card' THEN amount ELSE 0 END) AS card,
              SUM(CASE WHEN method = 'credit' THEN amount ELSE 0 END) AS credit
       FROM payments GROUP BY sale_id
     ) p ON p.sale_id = s.id
     WHERE s.status <> 'voided' AND ${IN_RANGE("s.created_at")}
     GROUP BY day`,
    [range.from, range.to],
  );
  const refunds = await db.select<RefundRow[]>(
    `SELECT substr(created_at, 1, 10) AS day, SUM(amount) AS refunds
     FROM refunds WHERE ${IN_RANGE("created_at")} GROUP BY day`,
    [range.from, range.to],
  );
  return mergeSalesDays(sales, refunds);
}

// ---------- Best sellers ----------

export type BestSeller = {
  product_id: number;
  name: string;
  barcode: string | null;
  /** Units sold less units refunded. */
  qty: number;
  /** Item sales after item discounts (before bill discounts and tax), less refunded units. */
  amount: number;
};

export async function bestSellers(range: DateRange, limit = 50): Promise<BestSeller[]> {
  const db = await getDb();
  return db.select<BestSeller[]>(
    // Wrapped so WHERE and ORDER BY see only the totals (si.qty and r.qty would be ambiguous).
    `SELECT * FROM (
       SELECT p.id AS product_id, p.name, p.barcode,
              SUM(si.qty - COALESCE(r.returned, 0)) AS qty,
              SUM((si.line_total * (si.qty - COALESCE(r.returned, 0)) + si.qty / 2) / si.qty) AS amount
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       JOIN products p ON p.id = si.product_id
       LEFT JOIN (SELECT sale_item_id, SUM(qty) AS returned FROM refund_items GROUP BY sale_item_id) r
         ON r.sale_item_id = si.id
       WHERE s.status <> 'voided' AND ${IN_RANGE("s.created_at")}
       GROUP BY p.id
     ) t
     WHERE t.qty > 0
     ORDER BY t.qty DESC, t.amount DESC, t.name COLLATE NOCASE
     LIMIT ${Math.trunc(limit)}`,
    [range.from, range.to],
  );
}

// ---------- Profit (admin only) ----------

export type ProfitDay = {
  day: string;
  saleCount: number;
  /** Without tax, after discounts, less refunds. */
  revenue: number;
  cost: number;
  profit: number;
  /** Basis points of revenue; null with no revenue. */
  marginBp: number | null;
};

export async function profitReport(range: DateRange): Promise<ProfitDay[]> {
  await getDb();
  return invoke<ProfitDay[]>("profit_report", range);
}

export function totalProfit(days: ProfitDay[]): ProfitDay {
  const total = days.reduce(
    (t, d) => ({ ...t, saleCount: t.saleCount + d.saleCount, revenue: t.revenue + d.revenue, cost: t.cost + d.cost }),
    { day: "Total", saleCount: 0, revenue: 0, cost: 0, profit: 0, marginBp: null as number | null },
  );
  total.profit = total.revenue - total.cost;
  total.marginBp = marginBp(total.profit, total.revenue);
  return total;
}

/** Same as `margin_bp` in reports.rs. */
export function marginBp(profit: number, revenue: number): number | null {
  if (revenue <= 0) return null;
  const sign = profit < 0 ? -1 : 1;
  const p = BigInt(Math.abs(profit)) * 10000n;
  const r = BigInt(revenue);
  return sign * Number((2n * p + r) / (2n * r));
}

/** 2512 -> "25.1%". */
export function formatMargin(bp: number | null): string {
  if (bp === null) return "—";
  const sign = bp < 0 ? "-" : "";
  const tenths = Math.round(Math.abs(bp) / 10);
  return `${sign}${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

// ---------- CSV ----------

const money = formatPlainAmount;

export function salesCsvRows(days: SalesDay[]): string[][] {
  const rows = [...days, totalSalesDays(days)];
  return [
    ["Date", "Sales", "Sales total", "Cash", "Card", "On account", "Refunds", "Net"],
    ...rows.map((d) => [
      d.day,
      String(d.saleCount),
      money(d.sales),
      money(d.cash),
      money(d.card),
      money(d.credit),
      money(d.refunds),
      money(d.net),
    ]),
  ];
}

export function bestSellersCsvRows(items: BestSeller[]): string[][] {
  return [
    ["Rank", "Product", "Barcode", "Units sold", "Sales"],
    ...items.map((b, i) => [String(i + 1), b.name, b.barcode ?? "", String(b.qty), money(b.amount)]),
  ];
}

export function profitCsvRows(days: ProfitDay[]): string[][] {
  const rows = [...days, totalProfit(days)];
  return [
    ["Date", "Sales", "Revenue (no tax)", "Cost", "Profit", "Margin"],
    ...rows.map((d) => [d.day, String(d.saleCount), money(d.revenue), money(d.cost), money(d.profit), formatMargin(d.marginBp)]),
  ];
}

/** "sales-2026-12-01-to-2026-12-18.csv", or one date when the range is a single day. */
export function csvFileName(report: string, range: DateRange | null): string {
  if (!range) return `${report}-${localDate(new Date())}.csv`;
  return range.from === range.to ? `${report}-${range.from}.csv` : `${report}-${range.from}-to-${range.to}.csv`;
}

/** Saves CSV text to the Downloads folder (Rust `save_csv`). Returns the saved path. */
export function saveCsv(fileName: string, content: string): Promise<string> {
  return invoke<string>("save_csv", { fileName, content });
}
