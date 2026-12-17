// Stock adjustment rules. The dialog uses these to work out the signed change
// before it is saved, together with a stock_movements row, in one transaction.

/** What the person is doing, as shown in the stock dialog. */
export type AdjustmentKind = "purchase" | "return" | "damage" | "count";

/** The matching `stock_movements.reason` value. */
export type MovementReason = "purchase" | "return" | "damage" | "adjustment";

export const ADJUSTMENT_KINDS: { kind: AdjustmentKind; label: string; hint: string }[] = [
  { kind: "purchase", label: "Stock received", hint: "Quantity received (adds to stock)" },
  { kind: "return", label: "Customer return", hint: "Quantity returned to the shelf (adds to stock)" },
  { kind: "damage", label: "Damaged or lost", hint: "Quantity to remove from stock" },
  { kind: "count", label: "Stock count", hint: "Quantity actually counted on the shelf" },
];

export type StockChange =
  | { ok: true; changeQty: number; reason: MovementReason; newQty: number }
  | { ok: false; error: string };

/** Parses a whole, non-negative number such as "12". Returns null otherwise. */
export function parseWholeNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Works out the signed stock change for an adjustment.
 * `quantity` is the amount moved, except for "count", where it is the new total.
 */
export function computeStockChange(
  kind: AdjustmentKind,
  quantity: number,
  currentQty: number,
): StockChange {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    return { ok: false, error: "Enter a whole number of 0 or more." };
  }

  if (kind === "count") {
    const changeQty = quantity - currentQty;
    if (changeQty === 0) return { ok: false, error: "The count matches the current stock." };
    return { ok: true, changeQty, reason: "adjustment", newQty: quantity };
  }

  if (quantity === 0) return { ok: false, error: "Enter a quantity greater than 0." };

  if (kind === "damage") {
    const newQty = currentQty - quantity;
    if (newQty < 0) {
      return { ok: false, error: `Only ${currentQty} in stock, so you cannot remove ${quantity}.` };
    }
    return { ok: true, changeQty: -quantity, reason: "damage", newQty };
  }

  return { ok: true, changeQty: quantity, reason: kind, newQty: currentQty + quantity };
}
