import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./db", () => ({ getDb: vi.fn() }));

import {
  agingByCustomer,
  checkAccountPayment,
  parseReminderDays,
  creditAging,
  customerFormErrors,
  reminderDue,
  reminderMessage,
  withBalance,
  type LedgerEntry,
} from "./credit";

const entry = (at: string, amount: number, over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  customer_id: 1,
  at: `${at} 10:00:00`,
  kind: amount > 0 ? "sale" : "payment",
  ref: "x",
  sale_id: null,
  payment_id: null,
  amount,
  method: null,
  ...over,
});

describe("customerFormErrors", () => {
  it("needs a name; the phone is optional but must look like one", () => {
    expect(customerFormErrors({ name: "Nimal", phone: "", note: "" })).toEqual({});
    expect(customerFormErrors({ name: "Nimal", phone: "077 123-4567", note: "" })).toEqual({});
    expect(customerFormErrors({ name: "Nimal", phone: "+94 (77) 1234567", note: "" })).toEqual({});
    expect(customerFormErrors({ name: "  ", phone: "", note: "" }).name).toBeDefined();
    expect(customerFormErrors({ name: "Nimal", phone: "12345", note: "" }).phone).toBeDefined();
    expect(customerFormErrors({ name: "Nimal", phone: "077-abc-4567", note: "" }).phone).toBeDefined();
  });
});

describe("withBalance", () => {
  it("runs the balance down the ledger", () => {
    const rows = withBalance([entry("2026-12-01", 1000), entry("2026-12-05", -300), entry("2026-12-06", 500)]);
    expect(rows.map((r) => r.balance)).toEqual([1000, 700, 1200]);
  });
});

describe("creditAging", () => {
  const today = "2026-12-18";

  it("pays off the oldest credit first", () => {
    const aging = creditAging([entry("2026-11-01", 1000), entry("2026-11-20", 500), entry("2026-12-01", -1200)], today);
    // The November 1st sale is paid off; Rs 3 of the 20th is still owed.
    expect(aging).toEqual({ balance: 300, oldestUnpaidAt: "2026-11-20 10:00:00", daysOwed: 28 });
  });

  it("is empty when nothing is owed", () => {
    expect(creditAging([entry("2026-11-01", 1000), entry("2026-11-02", -1000)], today)).toEqual({
      balance: 0,
      oldestUnpaidAt: null,
      daysOwed: null,
    });
    expect(creditAging([], today).daysOwed).toBeNull();
  });

  it("uses money paid in advance against later credit", () => {
    // The shop owed Rs 2 (refund after payment), then a Rs 5 sale on credit.
    const aging = creditAging([entry("2026-12-01", -200), entry("2026-12-10", 500)], today);
    expect(aging).toEqual({ balance: 300, oldestUnpaidAt: "2026-12-10 10:00:00", daysOwed: 8 });
  });

  it("sorts entries by date first", () => {
    const aging = creditAging([entry("2026-12-10", -500), entry("2026-12-01", 500), entry("2026-12-15", 100)], today);
    expect(aging.oldestUnpaidAt).toBe("2026-12-15 10:00:00");
  });

  it("works per customer", () => {
    const map = agingByCustomer(
      [entry("2026-11-01", 1000), entry("2026-12-01", 200, { customer_id: 2 }), entry("2026-11-05", -1000)],
      today,
    );
    expect(map.get(1)?.balance).toBe(0);
    expect(map.get(2)).toMatchObject({ balance: 200, daysOwed: 17 });
  });
});

describe("checkAccountPayment", () => {
  it("accepts up to what is owed", () => {
    expect(checkAccountPayment("", 5000, "Rs")).toEqual({ amount: null, error: null });
    expect(checkAccountPayment("20", 5000, "Rs")).toEqual({ amount: 2000, error: null });
    expect(checkAccountPayment("50.00", 5000, "Rs")).toEqual({ amount: 5000, error: null });
    expect(checkAccountPayment("50.01", 5000, "Rs").error).toBe("The customer owes only Rs 50.00.");
    expect(checkAccountPayment("0", 5000, "Rs").error).toBe("Enter the amount paid.");
    expect(checkAccountPayment("abc", 5000, "Rs").error).toBe("Enter the amount paid.");
    expect(checkAccountPayment("10", 0, "Rs").error).toBe("This customer owes nothing.");
  });
});

describe("reminders", () => {
  it("read the setting safely", () => {
    expect(parseReminderDays("14")).toBe(14);
    expect(parseReminderDays(undefined)).toBe(30);
    expect(parseReminderDays("0")).toBe(30);
    expect(parseReminderDays("2.5")).toBe(30);
    expect(parseReminderDays("abc")).toBe(30);
  });

  it("are due after the set number of days", () => {
    expect(reminderDue({ balance: 100, oldestUnpaidAt: "x", daysOwed: 30 }, 30)).toBe(true);
    expect(reminderDue({ balance: 100, oldestUnpaidAt: "x", daysOwed: 29 }, 30)).toBe(false);
    expect(reminderDue({ balance: 0, oldestUnpaidAt: null, daysOwed: null }, 30)).toBe(false);
    expect(reminderDue(undefined, 30)).toBe(false);
  });

  it("make a short message", () => {
    expect(
      reminderMessage({
        shopName: "Lanka Mini Mart",
        shopPhone: "081 222 3333",
        customerName: "Nimal Fernando",
        balance: 250000,
        since: "2026-11-10 09:00:00",
        currency: "Rs",
      }),
    ).toBe(
      "Dear Nimal, this is a friendly reminder from Lanka Mini Mart that Rs 2,500.00 is due on your account since 2026-11-10. " +
        "Please pay at your next visit. Thank you! Questions? Call 081 222 3333.",
    );
    expect(
      reminderMessage({ shopName: "", shopPhone: "", customerName: "Sunil", balance: 100, since: null, currency: "Rs" }),
    ).toBe("Dear Sunil, this is a friendly reminder from the shop that Rs 1.00 is due on your account. Please pay at your next visit. Thank you!");
  });
});
