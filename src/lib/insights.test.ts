import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./db", () => ({ getDb: vi.fn() }));

import {
  abcAnalysis,
  abcCsvRows,
  deadStockCsvRows,
  reorderCsvRows,
  addDays,
  averageBill,
  changeBp,
  daysBetween,
  deadStock,
  formatChange,
  formatSpeed,
  reorderList,
  type ProductPerformance,
  type ReorderRow,
} from "./insights";

describe("dates", () => {
  it("counts whole days, ignoring the time", () => {
    expect(daysBetween("2026-12-01", "2026-12-18")).toBe(17);
    expect(daysBetween("2026-12-18 23:59:00", "2026-12-18")).toBe(0);
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
  });
  it("adds days across months", () => {
    expect(addDays("2026-12-18", -7)).toBe("2026-12-11");
    expect(addDays("2027-01-03", -7)).toBe("2026-12-27");
  });
});

describe("dashboard figures", () => {
  it("averages bills, rounding half up", () => {
    expect(averageBill({ day: "", saleCount: 0, sales: 0, refunds: 0 })).toBe(0);
    expect(averageBill({ day: "", saleCount: 3, sales: 1000, refunds: 0 })).toBe(333);
    expect(averageBill({ day: "", saleCount: 2, sales: 1001, refunds: 0 })).toBe(501);
  });
  it("compares with last week", () => {
    expect(changeBp(11250, 10000)).toBe(1250);
    expect(changeBp(9700, 10000)).toBe(-300);
    expect(changeBp(500, 0)).toBeNull();
    expect(changeBp(0, 400)).toBe(-10000);
    expect(changeBp(-100, -200)).toBe(5000); // a loss halved is better
    expect(formatChange(1250)).toBe("+12.5%");
    expect(formatChange(-300)).toBe("-3.0%");
    expect(formatChange(0)).toBe("0.0%");
    expect(formatChange(null)).toBe("—");
  });
});

const row = (over: Partial<ReorderRow>): ReorderRow => ({
  id: 1,
  name: "Tea",
  barcode: null,
  supplier: null,
  stock_qty: 10,
  low_stock_at: 2,
  sold: 0,
  created_at: "2026-01-01 08:00:00",
  ...over,
});

describe("reorderList", () => {
  const today = "2026-12-18";

  it("orders enough for the delivery time plus the cover period", () => {
    // 60 sold in 30 days = 2 a day; need 2 * (3 + 14) = 34; have 10.
    const [group] = reorderList([row({ sold: 60 })], today);
    expect(group.items[0]).toMatchObject({ perDay: 2, daysLeft: 5, suggested: 24 });
    expect(group.units).toBe(24);
  });

  it("leaves out products with enough stock", () => {
    expect(reorderList([row({ sold: 60, stock_qty: 34 })], today)).toEqual([]);
    expect(reorderList([row({ sold: 0, stock_qty: 3 })], today)).toEqual([]);
  });

  it("includes slow products at their alert level, ordering above it", () => {
    const [group] = reorderList([row({ sold: 0, stock_qty: 2, low_stock_at: 5 })], today);
    expect(group.items[0]).toMatchObject({ daysLeft: null, suggested: 4 });
  });

  it("uses only the days a new product has been on sale", () => {
    // Added 10 days ago (today counts), sold 20: 2 a day, not 20/30.
    const [group] = reorderList([row({ sold: 20, stock_qty: 0, created_at: "2026-12-09 10:00:00" })], today);
    expect(group.items[0]).toMatchObject({ perDay: 2, daysLeft: 0, suggested: 34 });
  });

  it("averages a brand-new product over a week at least", () => {
    // Added today, sold 7: 1 a day, not 7.
    const [group] = reorderList([row({ sold: 7, stock_qty: 13, created_at: "2026-12-18 08:00:00" })], today);
    expect(group.items[0]).toMatchObject({ perDay: 1, daysLeft: 13, suggested: 4 });
  });

  it("makes up negative stock", () => {
    const [group] = reorderList([row({ sold: 30, stock_qty: -2 })], today);
    // need 17; have -2.
    expect(group.items[0].suggested).toBe(19);
  });

  it("groups by supplier, most urgent first, no supplier last", () => {
    const groups = reorderList(
      [
        row({ id: 1, name: "Soap", supplier: "unilever", sold: 30, stock_qty: 5 }),
        row({ id: 2, name: "Milk", supplier: null, sold: 90, stock_qty: 1 }),
        row({ id: 3, name: "Shampoo", supplier: "unilever", sold: 90, stock_qty: 6 }),
        row({ id: 4, name: "Tea", supplier: "Akbar", sold: 30, stock_qty: 0 }),
      ],
      today,
      { windowDays: 30, leadDays: 2, coverDays: 7 },
    );
    expect(groups.map((g) => g.supplier)).toEqual(["Akbar", "unilever", null]);
    expect(groups[1].items.map((i) => i.name)).toEqual(["Shampoo", "Soap"]);
  });

  it("describes speed", () => {
    expect(formatSpeed(0)).toBe("Not selling");
    expect(formatSpeed(2.46)).toBe("2.5 a day");
    expect(formatSpeed(0.25)).toBe("1.8 a week");
  });
});

const perf = (over: Partial<ProductPerformance>): ProductPerformance => ({
  productId: 1,
  name: "Tea",
  barcode: null,
  category: null,
  supplier: null,
  isActive: true,
  stockQty: 0,
  costPrice: 100,
  qtySold: 0,
  revenue: 0,
  cost: 0,
  profit: 0,
  marginBp: null,
  lastSoldAt: null,
  createdAt: "2026-01-01 08:00:00",
  ...over,
});

describe("abcAnalysis", () => {
  it("splits profit 80 / 15 / 5", () => {
    const items = abcAnalysis([
      perf({ productId: 1, name: "A1", qtySold: 1, profit: 7000 }),
      perf({ productId: 2, name: "A2", qtySold: 1, profit: 1500 }),
      perf({ productId: 3, name: "B1", qtySold: 1, profit: 1000 }),
      perf({ productId: 4, name: "C1", qtySold: 1, profit: 500 }),
      perf({ productId: 5, name: "Loss", qtySold: 1, profit: -200 }),
      perf({ productId: 6, name: "Unsold", qtySold: 0, profit: 0 }),
    ]);
    expect(items.map((i) => [i.name, i.abc])).toEqual([
      ["A1", "A"],
      ["A2", "A"],
      ["B1", "B"],
      ["C1", "C"],
      ["Loss", "C"],
    ]);
    expect(items[0].shareBp).toBe(7000);
    expect(items[4].shareBp).toBe(0);
  });

  it("handles no profit at all", () => {
    expect(abcAnalysis([perf({ qtySold: 2, profit: 0 })])[0].abc).toBe("C");
    expect(abcAnalysis([])).toEqual([]);
  });
});

describe("deadStock", () => {
  const today = "2026-12-18";
  const rows = [
    perf({ productId: 1, name: "Recent", stockQty: 5, lastSoldAt: "2026-12-10 09:00:00" }),
    perf({ productId: 2, name: "Old", stockQty: 3, costPrice: 1000, lastSoldAt: "2026-09-01 09:00:00" }),
    perf({ productId: 3, name: "Never", stockQty: 10, costPrice: 500, createdAt: "2026-08-01 09:00:00" }),
    perf({ productId: 4, name: "Sold out", stockQty: 0, lastSoldAt: "2026-01-01 09:00:00" }),
  ];

  it("lists in-stock products idle for the chosen days, by money tied up", () => {
    const dead = deadStock(rows, today, 60);
    expect(dead.map((d) => d.name)).toEqual(["Never", "Old"]);
    expect(dead[0]).toMatchObject({ neverSold: true, tiedUp: 5000, idleDays: 139 });
    expect(dead[1]).toMatchObject({ neverSold: false, tiedUp: 3000, idleDays: 108 });
  });

  it("uses the threshold", () => {
    expect(deadStock(rows, today, 7).map((d) => d.name)).toEqual(["Never", "Old", "Recent"]);
    expect(deadStock(rows, today, 120).map((d) => d.name)).toEqual(["Never"]);
  });
});

describe("CSV rows", () => {
  it("lists reorder items under their supplier", () => {
    const rows = reorderCsvRows(reorderList([row({ sold: 60, supplier: "Akbar", barcode: "123" }), row({ id: 2, name: "Salt", sold: 0, stock_qty: 0 })], "2026-12-18"));
    expect(rows).toEqual([
      ["Supplier", "Product", "Barcode", "In stock", "Sold a day", "Days left", "Order"],
      ["Akbar", "Tea", "123", "10", "2", "5", "24"],
      ["No supplier", "Salt", "", "0", "0", "", "3"],
    ]);
  });

  it("writes money as plain amounts", () => {
    const abc = abcAnalysis([perf({ qtySold: 3, revenue: 30000, cost: 18000, profit: 12000, marginBp: 4000, category: "Drinks" })]);
    expect(abcCsvRows(abc)[1]).toEqual(["A", "Tea", "Drinks", "3", "300.00", "180.00", "120.00", "40.0%", "100.0%"]);
    const dead = deadStock([perf({ stockQty: 4, costPrice: 12550, lastSoldAt: "2026-09-01 10:00:00" })], "2026-12-18", 30);
    expect(deadStockCsvRows(dead)[1]).toEqual(["Tea", "", "", "4", "125.50", "502.00", "2026-09-01", "108"]);
  });
});
