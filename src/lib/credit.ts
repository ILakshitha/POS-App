// The credit book: customer accounts, what they owe, and payment reminders.
// Saving goes through Rust commands (src-tauri/src/credit.rs); reading and the
// calculations are here. Money is in cents.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import { daysBetween } from "./insights";
import { formatMoney, parseMoney } from "./money";

// ---------- Customers ----------

export type Customer = {
  id: number;
  name: string;
  phone: string | null;
  note: string | null;
  is_active: number; // 1 or 0
  /** What they owe now. Negative: the shop owes them. */
  balance: number;
  last_paid_at: string | null;
};

export type CustomerFormValues = { name: string; phone: string; note: string };
export type CustomerFormErrors = Partial<Record<keyof CustomerFormValues, string>>;

/** Same rules as `clean_customer` in credit.rs. */
export function customerFormErrors(v: CustomerFormValues): CustomerFormErrors {
  const errors: CustomerFormErrors = {};
  const name = v.name.trim().replace(/\s+/g, " ");
  if (name === "") errors.name = "Enter the customer's name.";
  else if (name.length > 80) errors.name = "The name is too long.";
  const phone = v.phone.replace(/[\s\-()]/g, "");
  if (phone !== "") {
    const digits = phone.startsWith("+") ? phone.slice(1) : phone;
    if (!/^\d{7,15}$/.test(digits)) errors.phone = "Enter a phone number of 7 to 15 digits, or leave it empty.";
  }
  return errors;
}

/** The SQL for a customer's balance; `c` is the customers table. Same as `balance` in credit.rs. */
const BALANCE_SQL = `(
  (SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN sales s ON s.id = p.sale_id
    WHERE s.customer_id = c.id AND p.method = 'credit' AND s.status <> 'voided')
  - (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r JOIN sales s ON s.id = r.sale_id
    WHERE s.customer_id = c.id AND r.method = 'credit')
  - (SELECT COALESCE(SUM(amount), 0) FROM credit_payments WHERE customer_id = c.id)
)`;

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Customers matching part of the name or phone, those owing most first. */
export async function listCustomers(search: string, includeClosed = false): Promise<Customer[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (!includeClosed) where.push("c.is_active = 1");
  const text = search.trim();
  if (text !== "") {
    params.push(`%${escapeLike(text)}%`, `%${escapeLike(text.replace(/[\s\-()]/g, ""))}%`);
    where.push("(c.name LIKE $1 ESCAPE '\\' OR c.phone LIKE $2 ESCAPE '\\')");
  }
  const db = await getDb();
  return db.select<Customer[]>(
    `SELECT c.id, c.name, c.phone, c.note, c.is_active, ${BALANCE_SQL} AS balance,
            (SELECT MAX(created_at) FROM credit_payments WHERE customer_id = c.id) AS last_paid_at
     FROM customers c
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY c.is_active DESC, balance DESC, c.name COLLATE NOCASE
     LIMIT 500`,
    params,
  );
}

export async function getCustomer(id: number): Promise<Customer | null> {
  const db = await getDb();
  const rows = await db.select<Customer[]>(
    `SELECT c.id, c.name, c.phone, c.note, c.is_active, ${BALANCE_SQL} AS balance,
            (SELECT MAX(created_at) FROM credit_payments WHERE customer_id = c.id) AS last_paid_at
     FROM customers c WHERE c.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function saveCustomer(customer: {
  id: number | null;
  name: string;
  phone: string;
  note: string;
  isActive: boolean;
}): Promise<number> {
  await getDb();
  return invoke<number>("save_customer", {
    customer: { ...customer, phone: customer.phone.trim() || null, note: customer.note.trim() || null },
  });
}

// ---------- The ledger ----------

export type LedgerKind = "sale" | "refund" | "payment";

export type LedgerEntry = {
  customer_id: number;
  at: string;
  kind: LedgerKind;
  /** Invoice number, or PAY-00042 for a payment. */
  ref: string;
  sale_id: number | null;
  payment_id: number | null;
  /** Added to what is owed: positive for a credit sale, negative for refunds and payments. */
  amount: number;
  /** For payments: cash or card. */
  method: string | null;
};

const LEDGER_SQL = (filter: (column: string) => string) => `
  SELECT s.customer_id, s.created_at AS at, 'sale' AS kind, s.invoice_no AS ref, s.id AS sale_id,
         NULL AS payment_id, p.amount AS amount, NULL AS method
  FROM payments p JOIN sales s ON s.id = p.sale_id
  WHERE p.method = 'credit' AND s.status <> 'voided' AND ${filter("s.customer_id")}
  UNION ALL
  SELECT s.customer_id, r.created_at, 'refund', s.invoice_no, s.id, NULL, -r.amount, NULL
  FROM refunds r JOIN sales s ON s.id = r.sale_id
  WHERE r.method = 'credit' AND ${filter("s.customer_id")}
  UNION ALL
  SELECT customer_id, created_at, 'payment', printf('PAY-%05d', id), NULL, id, -amount, method
  FROM credit_payments
  WHERE ${filter("customer_id")}
  ORDER BY at, kind DESC`;

export async function customerLedger(customerId: number): Promise<LedgerEntry[]> {
  const db = await getDb();
  return db.select<LedgerEntry[]>(LEDGER_SQL((col) => `${col} = $1`), [customerId]);
}

/** Ledger entries of every customer who owes something, for reminders. */
export async function ledgerOfDebtors(): Promise<LedgerEntry[]> {
  const db = await getDb();
  return db.select<LedgerEntry[]>(
    LEDGER_SQL((col) => `${col} IN (SELECT c.id FROM customers c WHERE c.is_active = 1 AND ${BALANCE_SQL} > 0)`),
  );
}

/** The entries with the balance after each, oldest first. */
export function withBalance(entries: LedgerEntry[]): (LedgerEntry & { balance: number })[] {
  let balance = 0;
  return entries.map((e) => {
    balance += e.amount;
    return { ...e, balance };
  });
}

export type Aging = {
  balance: number;
  /** The date of the oldest credit sale not yet paid off (payments pay the oldest first). */
  oldestUnpaidAt: string | null;
  /** Days since then, or null when nothing is owed. */
  daysOwed: number | null;
};

/** Works out how long money has been owed, paying off the oldest credit first. */
export function creditAging(entries: LedgerEntry[], today: string): Aging {
  const open: { at: string; left: number }[] = [];
  let spare = 0; // payments made before there was anything to pay off
  for (const e of [...entries].sort((a, b) => a.at.localeCompare(b.at))) {
    if (e.amount > 0) {
      const used = Math.min(spare, e.amount);
      spare -= used;
      if (e.amount - used > 0) open.push({ at: e.at, left: e.amount - used });
    } else {
      let pay = -e.amount;
      while (pay > 0 && open.length > 0) {
        const used = Math.min(pay, open[0].left);
        open[0].left -= used;
        pay -= used;
        if (open[0].left === 0) open.shift();
      }
      spare += pay;
    }
  }
  const balance = entries.reduce((t, e) => t + e.amount, 0);
  const oldest = balance > 0 && open.length > 0 ? open[0].at : null;
  return { balance, oldestUnpaidAt: oldest, daysOwed: oldest === null ? null : daysBetween(oldest, today) };
}

/** Aging for each customer in a mixed list of entries. */
export function agingByCustomer(entries: LedgerEntry[], today: string): Map<number, Aging> {
  const by = new Map<number, LedgerEntry[]>();
  for (const e of entries) {
    const list = by.get(e.customer_id) ?? [];
    list.push(e);
    by.set(e.customer_id, list);
  }
  return new Map([...by].map(([id, list]) => [id, creditAging(list, today)]));
}

export const DEFAULT_REMINDER_DAYS = 30;
export const REMINDER_DAY_CHOICES = [7, 14, 30, 60];

/** The `credit_reminder_days` setting as a number of days (1 or more). */
export function parseReminderDays(value: string | null | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_REMINDER_DAYS;
}

/** A reminder is due when something has been owed for `reminderDays` days or more. */
export function reminderDue(aging: Aging | undefined, reminderDays: number): boolean {
  return !!aging && aging.balance > 0 && aging.daysOwed !== null && aging.daysOwed >= reminderDays;
}

/** A message to send the customer by SMS or WhatsApp. */
export function reminderMessage(args: {
  shopName: string;
  shopPhone: string;
  customerName: string;
  balance: number;
  since: string | null;
  currency: string;
}): string {
  const first = args.customerName.trim().split(/\s+/)[0] || args.customerName;
  const since = args.since ? ` since ${args.since.slice(0, 10)}` : "";
  const phone = args.shopPhone.trim() ? ` Questions? Call ${args.shopPhone.trim()}.` : "";
  return (
    `Dear ${first}, this is a friendly reminder from ${args.shopName.trim() || "the shop"} that ` +
    `${formatMoney(args.balance, args.currency)} is due on your account${since}. ` +
    `Please pay at your next visit. Thank you!${phone}`
  );
}

// ---------- Payments on an account ----------

export type AccountPaymentResult = { paymentId: number; balance: number };

/** The typed amount in cents and what is wrong with it. Nothing typed is not an error yet. */
export function checkAccountPayment(text: string, balance: number, currency: string): { amount: number | null; error: string | null } {
  if (text.trim() === "") return { amount: null, error: null };
  const amount = parseMoney(text);
  if (amount === null || amount <= 0) return { amount: null, error: "Enter the amount paid." };
  if (balance <= 0) return { amount: null, error: "This customer owes nothing." };
  if (amount > balance) return { amount: null, error: `The customer owes only ${formatMoney(balance, currency)}.` };
  return { amount, error: null };
}

/** Records a payment in the open shift (Rust checks it is not more than owed). */
export async function receiveAccountPayment(payment: {
  customerId: number;
  method: "cash" | "card";
  amount: number;
  note: string;
}): Promise<AccountPaymentResult> {
  await getDb();
  return invoke<AccountPaymentResult>("receive_account_payment", {
    payment: { ...payment, note: payment.note.trim() || null },
  });
}

/** Prints the payment slip. The first print of a cash payment opens the drawer. */
export async function printAccountPayment(paymentId: number, reprint = false): Promise<void> {
  await getDb();
  await invoke("print_account_payment", { paymentId, reprint });
}
