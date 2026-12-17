// Checks a product CSV before anything is saved: which rows can be imported,
// which have errors, which are already in the shop, and which categories are new.

import { parseCsv } from "./csv";
import { parseMoney } from "./money";
import { parseWholeNumber } from "./stock";

export const IMPORT_COLUMNS = ["barcode", "name", "category", "cost_price", "sell_price", "stock_qty"] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
const REQUIRED_COLUMNS: ImportColumn[] = ["name", "sell_price"];

export const DEFAULT_LOW_STOCK_AT = 5;
export const MAX_IMPORT_ROWS = 5000;

/** One product ready to save. Money is in cents. */
export type ImportProduct = {
  barcode: string | null;
  name: string;
  category: string | null;
  costPrice: number;
  sellPrice: number;
  openingStock: number;
  lowStockAt: number;
};

export type ImportRow = {
  /** Row number as a spreadsheet shows it; the header is row 1. */
  rowNumber: number;
  raw: Record<ImportColumn, string>;
  /** ok: will be imported. error: must be fixed. skip: already in the shop. */
  status: "ok" | "error" | "skip";
  messages: string[];
  product: ImportProduct | null;
};

export type ImportPreview =
  | { ok: false; error: string }
  | {
      ok: true;
      rows: ImportRow[];
      newCategories: string[];
      ignoredColumns: string[];
      counts: { ok: number; error: number; skip: number };
    };

/** What is already in the database, used to find duplicates and new categories. */
export type ExistingCatalog = {
  barcodes: Iterable<string>;
  productNames: Iterable<string>;
  categories: Iterable<string>;
};

/** "Sell Price" and "sell-price" both mean sell_price. */
function normaliseHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

const key = (text: string) => text.trim().toLowerCase();

export function buildImportPreview(csvText: string, existing: ExistingCatalog): ImportPreview {
  const parsed = parseCsv(csvText);
  if (parsed.error) return { ok: false, error: parsed.error };

  const nonBlank = (cells: string[]) => cells.some((c) => c.trim() !== "");
  const headerIndex = parsed.rows.findIndex(nonBlank);
  if (headerIndex === -1) return { ok: false, error: "The file is empty." };

  // Column positions from the header row.
  const header = parsed.rows[headerIndex].map(normaliseHeader);
  const position = new Map<ImportColumn, number>();
  const ignoredColumns: string[] = [];
  header.forEach((name, i) => {
    if ((IMPORT_COLUMNS as readonly string[]).includes(name) && !position.has(name as ImportColumn)) {
      position.set(name as ImportColumn, i);
    } else if (name !== "") {
      ignoredColumns.push(parsed.rows[headerIndex][i].trim());
    }
  });
  const missing = REQUIRED_COLUMNS.filter((c) => !position.has(c));
  if (missing.length > 0) {
    return {
      ok: false,
      error: `The first row must name the columns. Missing: ${missing.join(", ")}. Expected: ${IMPORT_COLUMNS.join(", ")}.`,
    };
  }

  const dataRows = parsed.rows
    .map((cells, i) => ({ cells, rowNumber: i + 1 }))
    .slice(headerIndex + 1)
    .filter(({ cells }) => nonBlank(cells));
  if (dataRows.length === 0) return { ok: false, error: "The file has a header row but no products." };
  if (dataRows.length > MAX_IMPORT_ROWS) {
    return { ok: false, error: `The file has ${dataRows.length} products. Import at most ${MAX_IMPORT_ROWS} at a time.` };
  }

  const existingBarcodes = new Set([...existing.barcodes].map((b) => b.trim()));
  const existingNames = new Set([...existing.productNames].map(key));
  const existingCategories = new Set([...existing.categories].map(key));

  // First pass: validate each row on its own.
  const rows: ImportRow[] = dataRows.map(({ cells, rowNumber }) => {
    const raw = Object.fromEntries(
      IMPORT_COLUMNS.map((c) => [c, position.has(c) ? (cells[position.get(c)!] ?? "").trim() : ""]),
    ) as Record<ImportColumn, string>;
    return validateRow(rowNumber, raw);
  });

  // Second pass: duplicates in the shop and inside the file.
  const barcodeRows = new Map<string, ImportRow[]>();
  const nameRows = new Map<string, ImportRow[]>(); // only rows without a barcode
  for (const row of rows) {
    if (!row.product) continue;
    const { barcode, name } = row.product;
    if (barcode !== null && existingBarcodes.has(barcode)) {
      skip(row, "A product with this barcode is already in the shop.");
    } else if (barcode === null && existingNames.has(key(name))) {
      skip(row, "A product with this name and no barcode is already in the shop.");
    } else if (barcode !== null) {
      barcodeRows.set(barcode, [...(barcodeRows.get(barcode) ?? []), row]);
    } else {
      nameRows.set(key(name), [...(nameRows.get(key(name)) ?? []), row]);
    }
  }
  const markRepeats = (groups: Map<string, ImportRow[]>, what: string) => {
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const numbers = group.map((r) => r.rowNumber).join(", ");
      for (const row of group) fail(row, `The same ${what} appears in rows ${numbers}.`);
    }
  };
  markRepeats(barcodeRows, "barcode");
  markRepeats(nameRows, "name without a barcode");

  // Categories that will be created, keeping the spelling first seen in the file.
  const newCategories = new Map<string, string>();
  for (const row of rows) {
    const category = row.status === "ok" ? row.product?.category : null;
    if (category && !existingCategories.has(key(category)) && !newCategories.has(key(category))) {
      newCategories.set(key(category), category);
    }
  }

  const counts = { ok: 0, error: 0, skip: 0 };
  for (const row of rows) counts[row.status]++;

  return { ok: true, rows, newCategories: [...newCategories.values()], ignoredColumns, counts };
}

function fail(row: ImportRow, message: string) {
  row.status = "error";
  row.messages.push(message);
}

function skip(row: ImportRow, message: string) {
  row.status = "skip";
  row.messages.push(message);
}

function validateRow(rowNumber: number, raw: Record<ImportColumn, string>): ImportRow {
  const messages: string[] = [];

  const name = raw.name;
  if (name === "") messages.push("Name is empty.");

  const barcode = raw.barcode === "" ? null : raw.barcode;
  if (barcode !== null && /\s/.test(barcode)) messages.push("Barcode contains spaces.");
  if (barcode !== null && /^\d(\.\d+)?e\+?\d+$/i.test(barcode)) {
    messages.push("Barcode looks like Excel scientific notation (e.g. 4.79E+12). Format the column as text and export again.");
  }

  const sellPrice = parseMoney(raw.sell_price);
  if (raw.sell_price === "") messages.push("sell_price is empty.");
  else if (sellPrice === null || sellPrice < 0) messages.push(`sell_price "${raw.sell_price}" is not a valid amount.`);

  const costPrice = raw.cost_price === "" ? 0 : parseMoney(raw.cost_price);
  if (costPrice === null || costPrice < 0) messages.push(`cost_price "${raw.cost_price}" is not a valid amount.`);

  const openingStock = raw.stock_qty === "" ? 0 : parseWholeNumber(raw.stock_qty);
  if (openingStock === null) messages.push(`stock_qty "${raw.stock_qty}" must be a whole number of 0 or more.`);

  const category = raw.category === "" ? null : raw.category;

  if (messages.length > 0) return { rowNumber, raw, status: "error", messages, product: null };

  return {
    rowNumber,
    raw,
    status: "ok",
    messages,
    product: {
      barcode,
      name,
      category,
      costPrice: costPrice as number,
      sellPrice: sellPrice as number,
      openingStock: openingStock as number,
      lowStockAt: DEFAULT_LOW_STOCK_AT,
    },
  };
}

/** The products that will be saved: rows marked ok. */
export function productsToImport(rows: ImportRow[]): ImportProduct[] {
  return rows.flatMap((r) => (r.status === "ok" && r.product ? [r.product] : []));
}
