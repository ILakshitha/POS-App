import { describe, expect, it } from "vitest";
import {
  bestSellersCsvRows,
  csvFileName,
  formatMargin,
  localDate,
  marginBp,
  mergeSalesDays,
  profitCsvRows,
  rangeError,
  rangeFor,
  salesCsvRows,
  totalProfit,
  totalSalesDays,
} from "./reports";

const today = new Date(2026, 11, 18, 15, 30); // 18 Dec 2026, local time

describe("dates", () => {
  it("formats local dates", () => {
    expect(localDate(today)).toBe("2026-12-18");
    expect(localDate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("works out preset ranges", () => {
    expect(rangeFor("today", today)).toEqual({ from: "2026-12-18", to: "2026-12-18" });
    expect(rangeFor("yesterday", today)).toEqual({ from: "2026-12-17", to: "2026-12-17" });
    expect(rangeFor("7days", today)).toEqual({ from: "2026-12-12", to: "2026-12-18" });
    expect(rangeFor("30days", today)).toEqual({ from: "2026-11-19", to: "2026-12-18" });
    expect(rangeFor("month", today)).toEqual({ from: "2026-12-01", to: "2026-12-18" });
    expect(rangeFor("lastMonth", today)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("crosses year ends", () => {
    const jan2 = new Date(2027, 0, 2);
    expect(rangeFor("7days", jan2)).toEqual({ from: "2026-12-27", to: "2027-01-02" });
    expect(rangeFor("lastMonth", jan2)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("checks custom ranges", () => {
    expect(rangeError({ from: "2026-12-01", to: "2026-12-18" })).toBeNull();
    expect(rangeError({ from: "2026-12-18", to: "2026-12-18" })).toBeNull();
    expect(rangeError({ from: "2026-12-19", to: "2026-12-18" })).toMatch(/after/);
    expect(rangeError({ from: "", to: "2026-12-18" })).toMatch(/both/);
  });
});

describe("sales by day", () => {
  const sales = [
    { day: "2026-12-02", sale_count: 1, sales: 5000, cash: 2000, card: 0, credit: 3000 },
    { day: "2026-12-01", sale_count: 2, sales: 12000, cash: 7000, card: 5000 },
  ];
  const refunds = [
    { day: "2026-12-02", refunds: 1000 },
    { day: "2026-12-03", refunds: 500 },
  ];

  it("merges sales and refunds by day, oldest first", () => {
    expect(mergeSalesDays(sales, refunds)).toEqual([
      { day: "2026-12-01", saleCount: 2, sales: 12000, cash: 7000, card: 5000, credit: 0, refunds: 0, net: 12000 },
      { day: "2026-12-02", saleCount: 1, sales: 5000, cash: 2000, card: 0, credit: 3000, refunds: 1000, net: 4000 },
      { day: "2026-12-03", saleCount: 0, sales: 0, cash: 0, card: 0, credit: 0, refunds: 500, net: -500 },
    ]);
  });

  it("totals the columns", () => {
    expect(totalSalesDays(mergeSalesDays(sales, refunds))).toEqual({
      day: "Total",
      saleCount: 3,
      sales: 17000,
      cash: 9000,
      card: 5000,
      credit: 3000,
      refunds: 1500,
      net: 15500,
    });
    expect(totalSalesDays([]).net).toBe(0);
  });

  it("exports CSV rows with a total line and plain amounts", () => {
    const rows = salesCsvRows(mergeSalesDays(sales, []));
    expect(rows[0]).toEqual(["Date", "Sales", "Sales total", "Cash", "Card", "On account", "Refunds", "Net"]);
    expect(rows[1]).toEqual(["2026-12-01", "2", "120.00", "70.00", "50.00", "0.00", "0.00", "120.00"]);
    expect(rows[rows.length - 1]).toEqual(["Total", "3", "170.00", "90.00", "50.00", "30.00", "0.00", "170.00"]);
  });
});

describe("profit", () => {
  it("matches margin_bp in Rust", () => {
    expect(marginBp(2500, 10000)).toBe(2500);
    expect(marginBp(1, 3)).toBe(3333);
    expect(marginBp(2, 3)).toBe(6667);
    expect(marginBp(-2, 3)).toBe(-6667);
    expect(marginBp(100, 0)).toBeNull();
  });

  it("formats margins", () => {
    expect(formatMargin(2512)).toBe("25.1%");
    expect(formatMargin(4000)).toBe("40.0%");
    expect(formatMargin(-6667)).toBe("-66.7%");
    expect(formatMargin(null)).toBe("—");
  });

  it("totals days and recomputes the margin", () => {
    const days = [
      { day: "2026-12-01", saleCount: 2, revenue: 10000, cost: 6000, profit: 4000, marginBp: 4000 },
      { day: "2026-12-02", saleCount: 1, revenue: 5000, cost: 4000, profit: 1000, marginBp: 2000 },
    ];
    expect(totalProfit(days)).toEqual({ day: "Total", saleCount: 3, revenue: 15000, cost: 10000, profit: 5000, marginBp: 3333 });
    expect(profitCsvRows(days)[profitCsvRows(days).length - 1]).toEqual(["Total", "3", "150.00", "100.00", "50.00", "33.3%"]);
  });
});

describe("csv", () => {
  it("ranks best sellers", () => {
    const rows = bestSellersCsvRows([{ product_id: 1, name: "Tea", barcode: null, qty: 12, amount: 300000 }]);
    expect(rows[1]).toEqual(["1", "Tea", "", "12", "3000.00"]);
  });

  it("names files after the report and dates", () => {
    expect(csvFileName("sales", { from: "2026-12-01", to: "2026-12-18" })).toBe("sales-2026-12-01-to-2026-12-18.csv");
    expect(csvFileName("sales", { from: "2026-12-18", to: "2026-12-18" })).toBe("sales-2026-12-18.csv");
    expect(csvFileName("low-stock", null)).toMatch(/^low-stock-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});
