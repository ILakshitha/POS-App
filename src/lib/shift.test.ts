import { describe, expect, it } from "vitest";
import { canCloseShift, cashCheck, parseCashAmount, shortDateTime } from "./shift";

describe("cashCheck", () => {
  it("is exact when counted matches expected", () => {
    expect(cashCheck(134500, 134500)).toEqual({ kind: "exact", amount: 0 });
  });
  it("is over when there is more cash", () => {
    expect(cashCheck(134500, 135500)).toEqual({ kind: "over", amount: 1000 });
  });
  it("is short when there is less cash", () => {
    expect(cashCheck(134500, 133500)).toEqual({ kind: "short", amount: 1000 });
    expect(cashCheck(5, 0)).toEqual({ kind: "short", amount: 5 });
  });
});

describe("shortDateTime", () => {
  it("drops the seconds", () => {
    expect(shortDateTime("2026-12-18 08:05:12")).toBe("2026-12-18 08:05");
  });
});

describe("parseCashAmount", () => {
  it("parses amounts into cents", () => {
    expect(parseCashAmount("5000", false)).toBe(500000);
    expect(parseCashAmount("1,250.50", false)).toBe(125050);
    expect(parseCashAmount("0", false)).toBe(0);
  });
  it("treats empty as zero only when allowed", () => {
    expect(parseCashAmount("  ", true)).toBe(0);
    expect(parseCashAmount("", false)).toBeNull();
  });
  it("refuses negative and invalid amounts", () => {
    expect(parseCashAmount("-5", true)).toBeNull();
    expect(parseCashAmount("12.345", true)).toBeNull();
    expect(parseCashAmount("abc", true)).toBeNull();
  });
});

describe("canCloseShift", () => {
  const kamal = { id: 2, name: "Kamal", role: "cashier" as const };
  const anne = { id: 1, name: "Anne", role: "admin" as const };
  it("lets the cashier who opened it close it", () => {
    expect(canCloseShift(kamal, 2)).toBe(true);
  });
  it("keeps other cashiers out", () => {
    expect(canCloseShift(kamal, 3)).toBe(false);
  });
  it("lets an admin close any shift", () => {
    expect(canCloseShift(anne, 2)).toBe(true);
  });
});
