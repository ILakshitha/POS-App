import { describe, expect, it } from "vitest";
import {
  EMPTY_CART,
  MAX_LINE_QTY,
  addItem,
  buildPayments,
  cartTotals,
  changeDue,
  changeQty,
  parseDiscount,
  parseCartJson,
  percentOf,
  quickCashAmounts,
  refreshCart,
  removeLine,
  setBillDiscount,
  setLineDiscount,
  summarisePayments,
  type Cart,
  type CartProduct,
} from "./cart";

const soap: CartProduct = { id: 1, name: "Soap", barcode: "111", sell_price: 12000, stock_qty: 10 };
const milk: CartProduct = { id: 2, name: "Milk", barcode: null, sell_price: 125050, stock_qty: 3 };

const cartOf = (...items: [CartProduct, number][]) =>
  items.reduce<Cart>((cart, [p, qty]) => addItem(cart, p, qty), EMPTY_CART);

describe("addItem", () => {
  it("adds a new line with a price snapshot", () => {
    const cart = addItem(EMPTY_CART, soap);
    expect(cart.lines).toEqual([
      { productId: 1, name: "Soap", barcode: "111", unitPrice: 12000, qty: 1, lineDiscount: 0, stockQty: 10 },
    ]);
  });

  it("increases the quantity when the product is already in the cart", () => {
    const cart = addItem(addItem(EMPTY_CART, soap), soap, 2);
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0].qty).toBe(3);
  });

  it("keeps the order products were added in", () => {
    expect(cartOf([soap, 1], [milk, 1], [soap, 1]).lines.map((l) => l.name)).toEqual(["Soap", "Milk"]);
  });

  it("does not change the cart it was given", () => {
    const before = addItem(EMPTY_CART, soap);
    addItem(before, soap);
    addItem(before, milk);
    expect(before.lines).toHaveLength(1);
    expect(before.lines[0].qty).toBe(1);
    expect(EMPTY_CART.lines).toHaveLength(0);
  });

  it.each([0, -1, 1.5])("rejects quantity %s", (qty) => {
    expect(() => addItem(EMPTY_CART, soap, qty)).toThrow(RangeError);
  });

  it("caps the quantity", () => {
    expect(addItem(EMPTY_CART, soap, MAX_LINE_QTY + 5).lines[0].qty).toBe(MAX_LINE_QTY);
  });
});

describe("changeQty and removeLine", () => {
  it("sets the quantity", () => {
    expect(changeQty(cartOf([soap, 1]), 1, 5).lines[0].qty).toBe(5);
  });

  it("removes the line at 0", () => {
    expect(changeQty(cartOf([soap, 1], [milk, 1]), 1, 0).lines.map((l) => l.productId)).toEqual([2]);
  });

  it("reduces a line discount that no longer fits", () => {
    let cart = setLineDiscount(cartOf([soap, 3]), 1, 30000);
    cart = changeQty(cart, 1, 2);
    expect(cart.lines[0].lineDiscount).toBe(24000);
  });

  it("ignores unknown products", () => {
    const cart = cartOf([soap, 1]);
    expect(changeQty(cart, 99, 4)).toEqual(cart);
    expect(removeLine(cart, 99)).toEqual(cart);
  });

  it.each([-1, 2.5, NaN])("rejects quantity %s", (qty) => {
    expect(() => changeQty(cartOf([soap, 1]), 1, qty)).toThrow(RangeError);
  });
});

describe("discounts", () => {
  it("sets a line discount up to the line value", () => {
    const cart = setLineDiscount(cartOf([soap, 2]), 1, 24000);
    expect(cart.lines[0].lineDiscount).toBe(24000);
  });

  it("refuses a line discount over the line value", () => {
    expect(() => setLineDiscount(cartOf([soap, 2]), 1, 24001)).toThrow(RangeError);
  });

  it("refuses a negative or fractional discount", () => {
    expect(() => setLineDiscount(cartOf([soap, 1]), 1, -1)).toThrow(RangeError);
    expect(() => setBillDiscount(EMPTY_CART, 0.5)).toThrow(RangeError);
  });
});

describe("percentOf", () => {
  it.each([
    [10000, 1000, 1000], // 10% of Rs 100
    [1250, 1000, 125],
    [1255, 1000, 126], // 125.5 rounds up
    [1254, 1000, 125],
    [999, 1800, 180], // 18% VAT of Rs 9.99 = 179.82
    [12345, 0, 0],
    [12345, 10000, 12345],
  ])("%i x %i bp = %i", (cents, bp, expected) => {
    expect(percentOf(cents, bp)).toBe(expected);
  });
});

describe("parseDiscount", () => {
  it.each([
    ["", 10000, 0],
    ["50", 10000, 5000],
    ["50.25", 10000, 5025],
    ["10%", 10000, 1000],
    ["12.5%", 10000, 1250],
    ["100%", 10000, 10000],
    ["33%", 1001, 330],
    [" 5 % ", 2000, 100],
  ])("%j of %i = %i", (text, base, expected) => {
    expect(parseDiscount(text, base)).toBe(expected);
  });

  it.each([
    ["101", 10000],
    ["101%", 10000],
    ["-5", 10000],
    ["abc", 10000],
    ["10.123%", 10000],
    ["%", 10000],
  ])("rejects %j of %i", (text, base) => {
    expect(parseDiscount(text, base)).toBeNull();
  });
});

describe("cartTotals", () => {
  it("is all zero for an empty cart", () => {
    expect(cartTotals(EMPTY_CART)).toEqual({
      itemCount: 0,
      grossTotal: 0,
      lineDiscountTotal: 0,
      subtotal: 0,
      billDiscount: 0,
      taxTotal: 0,
      grandTotal: 0,
    });
  });

  it("adds lines, line discounts and the bill discount", () => {
    let cart = cartOf([soap, 2], [milk, 1]); // 24000 + 125050
    cart = setLineDiscount(cart, 1, 4000);
    cart = setBillDiscount(cart, 5050);
    expect(cartTotals(cart)).toEqual({
      itemCount: 3,
      grossTotal: 149050,
      lineDiscountTotal: 4000,
      subtotal: 145050,
      billDiscount: 5050,
      taxTotal: 0,
      grandTotal: 140000,
    });
  });

  it("never lets the bill discount go past zero", () => {
    const cart = setBillDiscount(cartOf([soap, 1]), 99999);
    expect(cartTotals(cart)).toMatchObject({ billDiscount: 12000, grandTotal: 0 });
  });

  it("adds tax on the discounted subtotal", () => {
    const cart = setBillDiscount(cartOf([soap, 1]), 2000); // 10000 taxable
    expect(cartTotals(cart, 1800)).toMatchObject({ subtotal: 12000, taxTotal: 1800, grandTotal: 11800 });
  });

  it("rounds tax to the nearest cent", () => {
    const cart = cartOf([{ ...soap, sell_price: 999 }, 1]);
    expect(cartTotals(cart, 1800)).toMatchObject({ taxTotal: 180, grandTotal: 1179 });
  });

  it("matches line totals summed one by one for a 50-item bill", () => {
    let cart: Cart = EMPTY_CART;
    for (let i = 1; i <= 50; i++) cart = addItem(cart, { ...soap, id: i, sell_price: 1999 + i }, (i % 3) + 1);
    const expected = cart.lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0);
    expect(cartTotals(cart).grandTotal).toBe(expected);
    expect(Number.isSafeInteger(cartTotals(cart).grandTotal)).toBe(true);
  });
});

describe("summarisePayments", () => {
  it("needs the full amount", () => {
    expect(summarisePayments(10000, [{ method: "cash", amount: 6000 }])).toEqual({
      paid: 6000,
      remaining: 4000,
      change: 0,
      canComplete: false,
      error: null,
    });
  });

  it("gives change from cash", () => {
    expect(summarisePayments(8750, [{ method: "cash", amount: 10000 }])).toMatchObject({
      remaining: 0,
      change: 1250,
      canComplete: true,
    });
  });

  it("completes with an exact card payment", () => {
    expect(summarisePayments(8750, [{ method: "card", amount: 8750, reference: "1234" }])).toMatchObject({
      change: 0,
      canComplete: true,
    });
  });

  it("splits card and cash, with change from the cash part", () => {
    const result = summarisePayments(10000, [
      { method: "card", amount: 6000 },
      { method: "cash", amount: 5000 },
    ]);
    expect(result).toMatchObject({ paid: 11000, remaining: 0, change: 1000, canComplete: true });
  });

  it("refuses card payments over the bill", () => {
    const result = summarisePayments(10000, [{ method: "card", amount: 10001 }]);
    expect(result).toMatchObject({ canComplete: false, change: 0, error: expect.any(String) });
  });

  it("refuses zero payments", () => {
    const result = summarisePayments(10000, [
      { method: "card", amount: 10000 },
      { method: "cash", amount: 0 },
    ]);
    expect(result.canComplete).toBe(false);
  });

  it("completes a free bill with no payment", () => {
    expect(summarisePayments(0, [])).toMatchObject({ canComplete: true, change: 0 });
  });

  it("rejects fractional amounts", () => {
    expect(() => summarisePayments(100, [{ method: "cash", amount: 10.5 }])).toThrow(RangeError);
  });
});

describe("changeDue", () => {
  it.each([
    [8750, 10000, 1250],
    [8750, 8750, 0],
    [8750, 5000, 0],
  ])("bill %i, tendered %i -> %i", (total, tendered, change) => {
    expect(changeDue(total, tendered)).toBe(change);
  });
});

describe("quickCashAmounts", () => {
  it("offers the exact amount and round notes above it", () => {
    expect(quickCashAmounts(87550)).toEqual([87550, 90000, 100000, 500000]);
  });

  it("does not repeat an amount that is already round", () => {
    expect(quickCashAmounts(100000)).toEqual([100000, 500000]);
  });

  it("starts at zero for a free bill", () => {
    expect(quickCashAmounts(0)).toEqual([0]);
  });
});

describe("refreshCart", () => {
  it("keeps an unchanged bill as it is", () => {
    const cart = cartOf([soap, 2]);
    expect(refreshCart(cart, new Map([[1, soap]]))).toEqual({ cart, changes: [] });
  });

  it("uses new prices and names, and reports price changes", () => {
    const cart = cartOf([soap, 2]);
    const { cart: next, changes } = refreshCart(cart, new Map([[1, { ...soap, name: "Soap 100g", sell_price: 13000 }]]));
    expect(next.lines[0]).toMatchObject({ name: "Soap 100g", unitPrice: 13000, qty: 2 });
    expect(changes).toEqual(["Soap 100g: price changed from Rs 120.00 to Rs 130.00."]);
  });

  it("removes products that are no longer sold", () => {
    const { cart, changes } = refreshCart(cartOf([soap, 1], [milk, 1]), new Map([[2, milk]]));
    expect(cart.lines.map((l) => l.productId)).toEqual([2]);
    expect(changes[0]).toMatch(/Soap/);
  });

  it("reduces a discount that no longer fits a lower price", () => {
    const cart = setLineDiscount(cartOf([soap, 1]), 1, 12000);
    const { cart: next, changes } = refreshCart(cart, new Map([[1, { ...soap, sell_price: 5000 }]]));
    expect(next.lines[0].lineDiscount).toBe(5000);
    expect(changes).toHaveLength(2);
  });

  it("updates the stock used for warnings", () => {
    const { cart } = refreshCart(cartOf([soap, 1]), new Map([[1, { ...soap, stock_qty: 0 }]]));
    expect(cart.lines[0].stockQty).toBe(0);
  });
});

describe("parseCartJson", () => {
  it("round-trips a cart", () => {
    const cart = setBillDiscount(setLineDiscount(cartOf([soap, 2], [milk, 1]), 1, 500), 100);
    expect(parseCartJson(JSON.stringify(cart))).toEqual(cart);
  });

  it.each([
    "not json",
    "null",
    "[]",
    '{"lines":[],"billDiscount":-1}',
    '{"lines":[{"productId":1}],"billDiscount":0}',
    '{"lines":[{"productId":1,"name":"x","barcode":null,"unitPrice":1.5,"qty":1,"lineDiscount":0,"stockQty":1}],"billDiscount":0}',
  ])("rejects %j", (json) => {
    expect(parseCartJson(json)).toBeNull();
  });
});

describe("credit payments", () => {
  it("puts the rest of the bill on the account", () => {
    const typed = { cash: "", card: "", reference: "" };
    expect(buildPayments("credit", 10000, typed)).toEqual([{ method: "credit", amount: 10000 }]);
    expect(buildPayments("credit", 10000, { ...typed, cash: "30" })).toEqual([
      { method: "cash", amount: 3000 },
      { method: "credit", amount: 7000 },
    ]);
    // Paying it all now gives no change in credit mode: the cash is capped at the bill.
    expect(buildPayments("credit", 10000, { ...typed, cash: "500" })).toEqual([{ method: "cash", amount: 10000 }]);
  });

  it("counts credit like card: no change, not more than the bill", () => {
    expect(summarisePayments(10000, [{ method: "cash", amount: 3000 }, { method: "credit", amount: 7000 }])).toMatchObject({
      canComplete: true,
      change: 0,
    });
    expect(summarisePayments(10000, [{ method: "credit", amount: 12000 }]).error).toMatch(/credit payments cannot be more/);
  });
});

describe("buildPayments", () => {
  const typed = { cash: "", card: "", reference: "" };

  it("pays the whole bill by card", () => {
    expect(buildPayments("card", 8750, { ...typed, cash: "100", reference: " 77 " })).toEqual([
      { method: "card", amount: 8750, reference: "77" },
    ]);
  });

  it("reads the cash received", () => {
    expect(buildPayments("cash", 8750, { ...typed, cash: "1,000" })).toEqual([{ method: "cash", amount: 100000 }]);
  });

  it("leaves out empty and invalid amounts", () => {
    expect(buildPayments("cash", 8750, { ...typed, cash: "abc" })).toEqual([]);
    expect(buildPayments("split", 8750, { ...typed, card: "-5", cash: "" })).toEqual([]);
  });

  it("splits card then cash, ignoring card fields outside split", () => {
    expect(buildPayments("split", 10000, { cash: "50", card: "60", reference: "" })).toEqual([
      { method: "card", amount: 6000, reference: undefined },
      { method: "cash", amount: 5000 },
    ]);
    expect(buildPayments("cash", 10000, { cash: "100", card: "60", reference: "" })).toEqual([
      { method: "cash", amount: 10000 },
    ]);
  });
});
