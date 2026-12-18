// Turns the product form's text fields into a validated product, or field errors.

import { formatAmount, parseMoney } from "./money";
import { parseWholeNumber } from "./stock";

export type ProductFormValues = {
  barcode: string;
  name: string;
  categoryId: string; // "" means no category
  costPrice: string;
  sellPrice: string;
  lowStockAt: string;
  supplier: string;
  openingStock: string; // only used when creating a product
};

export type ProductInput = {
  barcode: string | null;
  name: string;
  categoryId: number | null;
  costPrice: number; // cents
  sellPrice: number; // cents
  lowStockAt: number;
  supplier: string | null;
};

export type NewProductInput = ProductInput & { openingStock: number };

export type FieldErrors = Partial<Record<keyof ProductFormValues, string>>;

export type ProductValidation<T> = { ok: true; value: T } | { ok: false; errors: FieldErrors };

export const EMPTY_PRODUCT_FORM: ProductFormValues = {
  barcode: "",
  name: "",
  categoryId: "",
  costPrice: "",
  sellPrice: "",
  lowStockAt: "5",
  supplier: "",
  openingStock: "0",
};

export function productToFormValues(p: {
  barcode: string | null;
  name: string;
  category_id: number | null;
  cost_price: number;
  sell_price: number;
  low_stock_at: number;
  supplier: string | null;
}): ProductFormValues {
  return {
    barcode: p.barcode ?? "",
    name: p.name,
    categoryId: p.category_id === null ? "" : String(p.category_id),
    costPrice: formatAmount(p.cost_price),
    sellPrice: formatAmount(p.sell_price),
    lowStockAt: String(p.low_stock_at),
    supplier: p.supplier ?? "",
    openingStock: "0",
  };
}

function nonNegativeMoney(text: string, required: boolean): number | null | "invalid" {
  if (text.trim() === "") return required ? "invalid" : 0;
  const cents = parseMoney(text);
  return cents === null || cents < 0 ? "invalid" : cents;
}

export function validateProduct(values: ProductFormValues): ProductValidation<ProductInput> {
  const errors: FieldErrors = {};

  const name = values.name.trim();
  if (name === "") errors.name = "Enter a product name.";

  const barcode = values.barcode.trim();
  if (/\s/.test(barcode)) errors.barcode = "A barcode cannot contain spaces.";

  let categoryId: number | null = null;
  if (values.categoryId !== "") {
    categoryId = parseWholeNumber(values.categoryId);
    if (categoryId === null) errors.categoryId = "Choose a category.";
  }

  const sellPrice = nonNegativeMoney(values.sellPrice, true);
  if (sellPrice === "invalid") errors.sellPrice = "Enter a selling price, such as 1,250.00.";

  const costPrice = nonNegativeMoney(values.costPrice, false);
  if (costPrice === "invalid") errors.costPrice = "Enter a cost, such as 900.00, or leave it empty.";

  const lowStockAt = parseWholeNumber(values.lowStockAt);
  if (lowStockAt === null) errors.lowStockAt = "Enter a whole number of 0 or more.";

  const supplier = values.supplier.trim().replace(/\s+/g, " ");
  if (supplier.length > 80) errors.supplier = "Use a shorter supplier name.";

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      barcode: barcode === "" ? null : barcode,
      name,
      categoryId,
      costPrice: costPrice as number,
      sellPrice: sellPrice as number,
      lowStockAt: lowStockAt as number,
      supplier: supplier === "" ? null : supplier,
    },
  };
}

export function validateNewProduct(values: ProductFormValues): ProductValidation<NewProductInput> {
  const base = validateProduct(values);
  const openingStock = parseWholeNumber(values.openingStock === "" ? "0" : values.openingStock);
  if (openingStock === null) {
    const errors = base.ok ? {} : base.errors;
    return { ok: false, errors: { ...errors, openingStock: "Enter a whole number of 0 or more." } };
  }
  if (!base.ok) return base;
  return { ok: true, value: { ...base.value, openingStock } };
}

/** Turns a database error into a message a shop worker can act on. */
export function friendlyDbError(err: unknown): string {
  const message = String(err);
  if (message.includes("UNIQUE constraint failed: products.barcode")) {
    return "Another product already has this barcode.";
  }
  if (message.includes("UNIQUE constraint failed: categories.name")) {
    return "A category with this name already exists.";
  }
  return message;
}
