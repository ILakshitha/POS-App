import { describe, expect, it } from "vitest";
import {
  EMPTY_PRODUCT_FORM,
  friendlyDbError,
  productToFormValues,
  validateNewProduct,
  validateProduct,
  type ProductFormValues,
} from "./productForm";

const valid: ProductFormValues = {
  barcode: " 4792024011014 ",
  name: "  Anchor Milk Powder 400g ",
  categoryId: "3",
  costPrice: "1,100.00",
  sellPrice: "Rs 1,250.50",
  lowStockAt: "10",
  supplier: "  Lanka   Milk Foods ",
  openingStock: "24",
};

describe("validateProduct", () => {
  it("trims text and converts prices to cents", () => {
    expect(validateProduct(valid)).toEqual({
      ok: true,
      value: {
        barcode: "4792024011014",
        name: "Anchor Milk Powder 400g",
        categoryId: 3,
        costPrice: 110000,
        sellPrice: 125050,
        lowStockAt: 10,
        supplier: "Lanka Milk Foods",
      },
    });
  });

  it("stores no supplier as null and refuses very long names", () => {
    expect(validateProduct({ ...valid, supplier: "   " })).toMatchObject({ ok: true, value: { supplier: null } });
    const long = validateProduct({ ...valid, supplier: "x".repeat(81) });
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.errors.supplier).toMatch(/shorter/);
  });

  it("stores an empty barcode, category and cost as null, null and 0", () => {
    const result = validateProduct({ ...valid, barcode: "  ", categoryId: "", costPrice: "" });
    expect(result).toMatchObject({ ok: true, value: { barcode: null, categoryId: null, costPrice: 0 } });
  });

  it("allows a price of zero", () => {
    expect(validateProduct({ ...valid, sellPrice: "0" })).toMatchObject({ ok: true, value: { sellPrice: 0 } });
  });

  it("reports every invalid field at once", () => {
    const result = validateProduct({
      ...EMPTY_PRODUCT_FORM,
      barcode: "12 34",
      costPrice: "abc",
      lowStockAt: "-1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.errors).sort()).toEqual(
        ["barcode", "costPrice", "lowStockAt", "name", "sellPrice"].sort(),
      );
    }
  });

  it.each(["-5", "12.345", "1,2"])("rejects selling price %j", (sellPrice) => {
    expect(validateProduct({ ...valid, sellPrice })).toMatchObject({ ok: false, errors: { sellPrice: expect.any(String) } });
  });
});

describe("validateNewProduct", () => {
  it("adds the opening stock", () => {
    expect(validateNewProduct(valid)).toMatchObject({ ok: true, value: { openingStock: 24 } });
  });

  it("treats empty opening stock as 0", () => {
    expect(validateNewProduct({ ...valid, openingStock: "" })).toMatchObject({ ok: true, value: { openingStock: 0 } });
  });

  it("rejects negative opening stock alongside other errors", () => {
    const result = validateNewProduct({ ...valid, name: "", openingStock: "-3" });
    expect(result).toMatchObject({
      ok: false,
      errors: { name: expect.any(String), openingStock: expect.any(String) },
    });
  });
});

describe("productToFormValues", () => {
  it("shows cents as editable amounts and round-trips", () => {
    const values = productToFormValues({
      barcode: null,
      name: "Soap",
      category_id: null,
      cost_price: 9000,
      sell_price: 125000,
      low_stock_at: 5,
      supplier: "Unilever",
    });
    expect(values).toMatchObject({ barcode: "", categoryId: "", costPrice: "90.00", sellPrice: "1,250.00", supplier: "Unilever" });
    expect(validateProduct(values)).toMatchObject({ ok: true, value: { costPrice: 9000, sellPrice: 125000 } });
  });
});

describe("friendlyDbError", () => {
  it("explains duplicate barcodes", () => {
    expect(friendlyDbError("error returned from database: (code: 2067) UNIQUE constraint failed: products.barcode")).toBe(
      "Another product already has this barcode.",
    );
  });

  it("passes other errors through", () => {
    expect(friendlyDbError(new Error("disk I/O error"))).toContain("disk I/O error");
  });
});
