// Shifts: open the till with a float, close it by counting the cash.
// Saved and worked out in Rust (src-tauri/src/shift.rs).

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import { parseMoney } from "./money";
import { can, type SessionUser } from "./auth";

export type OpenShift = {
  shiftId: number;
  userId: number;
  openedBy: string;
  openedAt: string;
  openingCash: number;
};

/** The Z-report. Amounts in cents. */
export type ShiftSummary = {
  shiftId: number;
  openedBy: string;
  openedAt: string;
  closedBy: string | null;
  closedAt: string | null;
  openingCash: number;
  saleCount: number;
  voidCount: number;
  subtotal: number;
  billDiscounts: number;
  tax: number;
  totalSales: number;
  cashSales: number;
  cardSales: number;
  /** Put on customers' accounts. */
  creditSales: number;
  /** Refunds given in this shift, for sales from any shift. */
  refundCount: number;
  cashRefunds: number;
  cardRefunds: number;
  /** Taken off customers' accounts: no money moved. */
  creditRefunds: number;
  /** Customers paying back their accounts. Cash counts in the drawer. */
  accountCashReceived: number;
  accountCardReceived: number;
  expectedCash: number;
  countedCash: number | null;
  note: string | null;
};

export type ClosedShiftRow = {
  id: number;
  opened_by: string;
  opened_at: string;
  closed_at: string;
  expected_cash: number;
  counted_cash: number;
};

export type CashCheck = { kind: "exact" | "over" | "short"; amount: number };

/** Counted vs expected. `amount` is always zero or more. */
export function cashCheck(expected: number, counted: number): CashCheck {
  const diff = counted - expected;
  if (diff === 0) return { kind: "exact", amount: 0 };
  return { kind: diff > 0 ? "over" : "short", amount: Math.abs(diff) };
}

/** Same rule as `close_shift` in shift.rs: the cashier who opened it, or an admin. */
export function canCloseShift(user: SessionUser, openedByUserId: number): boolean {
  return user.id === openedByUserId || can(user, "seeAnyShift");
}

/**
 * A cash amount typed for opening or closing a shift, in cents, or null if it is
 * not a valid amount of zero or more. Empty counts as zero only if `emptyIsZero`.
 */
export function parseCashAmount(text: string, emptyIsZero: boolean): number | null {
  if (text.trim() === "") return emptyIsZero ? 0 : null;
  const cents = parseMoney(text);
  return cents === null || cents < 0 ? null : cents;
}

/** "2026-12-18 08:05:12" -> "2026-12-18 08:05". */
export function shortDateTime(sqliteDateTime: string): string {
  return sqliteDateTime.slice(0, 16);
}

export async function getCurrentShift(): Promise<OpenShift | null> {
  await getDb();
  return invoke<OpenShift | null>("current_shift");
}

export function openShift(openingCash: number): Promise<OpenShift> {
  return invoke<OpenShift>("open_shift", { openingCash });
}

export function closeShift(countedCash: number, note: string): Promise<ShiftSummary> {
  return invoke<ShiftSummary>("close_shift", { countedCash, note: note.trim() || null });
}

export function getShiftSummary(shiftId: number): Promise<ShiftSummary> {
  return invoke<ShiftSummary>("shift_summary", { shiftId });
}

export function printZReport(shiftId: number, reprint: boolean): Promise<void> {
  return invoke("print_z_report", { shiftId, reprint });
}

/** Recent closed shifts: all of them for an admin, or only `userId`'s. No cash figures for open shifts. */
export async function listClosedShifts(userId: number | null, limit = 20): Promise<ClosedShiftRow[]> {
  const db = await getDb();
  return db.select<ClosedShiftRow[]>(
    `SELECT s.id, u.name AS opened_by, s.opened_at, s.closed_at, s.expected_cash, s.counted_cash
     FROM shifts s JOIN users u ON u.id = s.user_id
     WHERE s.closed_at IS NOT NULL AND ($1 IS NULL OR s.user_id = $1)
     ORDER BY s.id DESC
     LIMIT ${Math.trunc(limit)}`,
    [userId],
  );
}
