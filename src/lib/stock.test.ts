import { describe, expect, it } from "vitest";
import { computeStockChange, parseWholeNumber } from "./stock";

describe("parseWholeNumber", () => {
  it.each([
    ["0", 0],
    ["12", 12],
    [" 7 ", 7],
  ])("%j -> %i", (text, value) => {
    expect(parseWholeNumber(text)).toBe(value);
  });

  it.each(["", "-1", "1.5", "1,000", "abc", "1e3", "99999999999999999"])("rejects %j", (text) => {
    expect(parseWholeNumber(text)).toBeNull();
  });
});

describe("computeStockChange", () => {
  it("adds received stock", () => {
    expect(computeStockChange("purchase", 10, 5)).toEqual({
      ok: true,
      changeQty: 10,
      reason: "purchase",
      newQty: 15,
    });
  });

  it("adds customer returns", () => {
    expect(computeStockChange("return", 2, 0)).toEqual({
      ok: true,
      changeQty: 2,
      reason: "return",
      newQty: 2,
    });
  });

  it("removes damaged stock", () => {
    expect(computeStockChange("damage", 3, 5)).toEqual({
      ok: true,
      changeQty: -3,
      reason: "damage",
      newQty: 2,
    });
  });

  it("allows removing all stock", () => {
    expect(computeStockChange("damage", 5, 5)).toMatchObject({ ok: true, newQty: 0 });
  });

  it("refuses to remove more than is in stock", () => {
    expect(computeStockChange("damage", 6, 5)).toMatchObject({ ok: false });
  });

  it("turns a count into the difference", () => {
    expect(computeStockChange("count", 8, 12)).toEqual({
      ok: true,
      changeQty: -4,
      reason: "adjustment",
      newQty: 8,
    });
    expect(computeStockChange("count", 12, 8)).toMatchObject({ ok: true, changeQty: 4 });
  });

  it("allows a count of zero", () => {
    expect(computeStockChange("count", 0, 3)).toMatchObject({ ok: true, changeQty: -3, newQty: 0 });
  });

  it("corrects negative stock with a count", () => {
    expect(computeStockChange("count", 4, -2)).toMatchObject({ ok: true, changeQty: 6 });
  });

  it("refuses a count that changes nothing", () => {
    expect(computeStockChange("count", 5, 5)).toMatchObject({ ok: false });
  });

  it.each(["purchase", "return", "damage"] as const)("refuses zero for %s", (kind) => {
    expect(computeStockChange(kind, 0, 5)).toMatchObject({ ok: false });
  });

  it.each([-1, 1.5, NaN])("refuses quantity %s", (qty) => {
    expect(computeStockChange("purchase", qty, 5)).toMatchObject({ ok: false });
  });
});
