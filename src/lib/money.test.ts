import { describe, expect, it } from "vitest";
import { formatAmount, formatMoney, formatPlainAmount, parseMoney } from "./money";

describe("formatMoney", () => {
  it.each([
    [0, "Rs 0.00"],
    [5, "Rs 0.05"],
    [50, "Rs 0.50"],
    [100, "Rs 1.00"],
    [15050, "Rs 150.50"],
    [99999, "Rs 999.99"],
    [100000, "Rs 1,000.00"],
    [125000, "Rs 1,250.00"],
    [123456789, "Rs 1,234,567.89"],
    [-125000, "-Rs 1,250.00"],
    [-5, "-Rs 0.05"],
  ])("%i cents -> %s", (cents, text) => {
    expect(formatMoney(cents)).toBe(text);
  });

  it("uses the currency it is given", () => {
    expect(formatMoney(125000, "LKR")).toBe("LKR 1,250.00");
  });

  it("formats without a currency", () => {
    expect(formatAmount(125000)).toBe("1,250.00");
    expect(formatAmount(-125000)).toBe("-1,250.00");
  });

  it.each([1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects %s", (bad) => {
    expect(() => formatMoney(bad)).toThrow(TypeError);
  });
});

describe("parseMoney", () => {
  it.each([
    ["0", 0],
    ["1250", 125000],
    ["1250.00", 125000],
    ["1250.5", 125050],
    ["1,250.50", 125050],
    ["1,234,567.89", 123456789],
    ["Rs 1,250.00", 125000],
    ["rs1250", 125000],
    ["Rs. 99", 9900],
    ["  42.10  ", 4210],
    [".5", 50],
    ["0.05", 5],
    ["7.", 700],
    ["-20", -2000],
    ["-Rs 1,250.00", -125000],
    ["Rs -1.50", -150],
    ["+3", 300],
    ["-0", 0],
  ])("%j -> %i cents", (text, cents) => {
    expect(parseMoney(text)).toBe(cents);
  });

  it.each([
    "",
    "   ",
    "Rs",
    ".",
    "-",
    "abc",
    "12a",
    "1.234",
    "1,25",
    "12,50.00",
    "1,2,3",
    ",100",
    "1 250",
    "--5",
    "-Rs -5",
    "1e3",
    "$100",
    "99999999999999999",
  ])("rejects %j", (text) => {
    expect(parseMoney(text)).toBeNull();
  });

  it("round-trips with formatMoney", () => {
    for (const cents of [0, 1, 99, 100, 15050, 125000, 123456789, -4210]) {
      expect(parseMoney(formatMoney(cents))).toBe(cents);
    }
  });
});

describe("formatPlainAmount", () => {
  it("has no grouping or currency", () => {
    expect(formatPlainAmount(125000)).toBe("1250.00");
    expect(formatPlainAmount(123456789)).toBe("1234567.89");
    expect(formatPlainAmount(-5)).toBe("-0.05");
    expect(formatPlainAmount(0)).toBe("0.00");
  });
});
