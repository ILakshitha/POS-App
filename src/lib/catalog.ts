// Database access for categories, products and stock. Components call these
// through the hooks in `src/hooks/useCatalog.ts`, never with raw SQL.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";
import type { NewProductInput, ProductInput } from "./productForm";
import type { ExistingCatalog, ImportProduct } from "./productImport";
import type { MovementReason } from "./stock";

export type Category = { id: number; name: string; product_count: number };

export type Product = {
  id: number;
  barcode: string | null;
  name: string;
  category_id: number | null;
  category_name: string | null;
  cost_price: number;
  sell_price: number;
  stock_qty: number;
  low_stock_at: number;
  supplier: string | null;
  is_active: number; // 1 or 0
};

/** "all", "none" (no category) or a category id. */
export type CategoryFilter = "all" | "none" | number;

export type ProductQuery = {
  search: string;
  category: CategoryFilter;
  includeInactive: boolean;
};

const PRODUCT_LIST_LIMIT = 500;

// ---------- Categories ----------

export async function listCategories(): Promise<Category[]> {
  const db = await getDb();
  return db.select<Category[]>(
    `SELECT c.id, c.name, COUNT(p.id) AS product_count
     FROM categories c
     LEFT JOIN products p ON p.category_id = c.id AND p.is_active = 1
     GROUP BY c.id
     ORDER BY c.name COLLATE NOCASE`,
  );
}

export async function createCategory(name: string): Promise<void> {
  const db = await getDb();
  await db.execute("INSERT INTO categories (name) VALUES ($1)", [name.trim()]);
}

export async function renameCategory(id: number, name: string): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE categories SET name = $1 WHERE id = $2", [name.trim(), id]);
}

/** Products in the category are kept and become uncategorized (ON DELETE SET NULL). */
export async function deleteCategory(id: number): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM categories WHERE id = $1", [id]);
}

// ---------- Products ----------

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Search matches part of the name, or the start of the barcode. */
export async function listProducts(query: ProductQuery): Promise<Product[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const param = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (!query.includeInactive) where.push("p.is_active = 1");

  if (query.category === "none") where.push("p.category_id IS NULL");
  else if (query.category !== "all") where.push(`p.category_id = ${param(query.category)}`);

  const search = query.search.trim();
  if (search !== "") {
    const like = escapeLike(search);
    where.push(
      `(p.name LIKE ${param(`%${like}%`)} ESCAPE '\\' OR p.barcode LIKE ${param(`${like}%`)} ESCAPE '\\')`,
    );
  }

  const db = await getDb();
  return db.select<Product[]>(
    `SELECT p.id, p.barcode, p.name, p.category_id, c.name AS category_name,
            p.cost_price, p.sell_price, p.stock_qty, p.low_stock_at, p.supplier, p.is_active
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY p.is_active DESC, p.name COLLATE NOCASE
     LIMIT ${PRODUCT_LIST_LIMIT}`,
    params,
  );
}

/** Supplier names already used, for suggestions in the product form. */
export async function listSuppliers(): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<{ supplier: string }[]>(
    "SELECT DISTINCT supplier FROM products WHERE supplier IS NOT NULL ORDER BY supplier COLLATE NOCASE",
  );
  return rows.map((r) => r.supplier);
}

/** Saved in one transaction with its opening-stock movement (Rust: `create_product`). */
export async function createProduct(product: NewProductInput): Promise<number> {
  await getDb();
  return invoke<number>("create_product", { product });
}

/**
 * Edits details and the active flag. Stock changes go through `adjustStock` so they are logged.
 * Products are never deleted; inactive ones are hidden from lists and sales.
 */
export async function updateProduct(id: number, p: ProductInput, active: boolean): Promise<void> {
  await getDb();
  // Admin only: the Rust command checks the logged-in user's role.
  await invoke("update_product", {
    product: {
      id,
      barcode: p.barcode,
      name: p.name,
      categoryId: p.categoryId,
      costPrice: p.costPrice,
      sellPrice: p.sellPrice,
      lowStockAt: p.lowStockAt,
      supplier: p.supplier,
      isActive: active,
    },
  });
}

/** Saved in one transaction with its stock movement (Rust: `adjust_stock`). Returns the new stock. */
export async function adjustStock(
  productId: number,
  changeQty: number,
  reason: MovementReason,
  note: string,
): Promise<number> {
  await getDb();
  return invoke<number>("adjust_stock", { productId, changeQty, reason, note: note || null });
}

/** The active product with exactly this barcode, if any. */
export async function findProductByBarcode(barcode: string): Promise<Product | null> {
  const db = await getDb();
  const rows = await db.select<Product[]>(
    `SELECT p.id, p.barcode, p.name, p.category_id, c.name AS category_name,
            p.cost_price, p.sell_price, p.stock_qty, p.low_stock_at, p.supplier, p.is_active
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.barcode = $1 AND p.is_active = 1`,
    [barcode.trim()],
  );
  return rows[0] ?? null;
}

// ---------- CSV import ----------

/** Barcodes, names and categories already saved, to check an import against. */
export async function getExistingCatalog(): Promise<ExistingCatalog> {
  const db = await getDb();
  const [products, categories] = await Promise.all([
    db.select<{ barcode: string | null; name: string }[]>("SELECT barcode, name FROM products"),
    db.select<{ name: string }[]>("SELECT name FROM categories"),
  ]);
  return {
    barcodes: products.flatMap((p) => (p.barcode ? [p.barcode] : [])),
    productNames: products.filter((p) => !p.barcode).map((p) => p.name),
    categories: categories.map((c) => c.name),
  };
}

/** All or nothing, in one transaction (Rust: `import_products`). Returns how many were saved. */
export async function importProducts(products: ImportProduct[]): Promise<number> {
  await getDb();
  return invoke<number>("import_products", { products });
}

// ---------- Settings ----------

export async function getSetting(key: string): Promise<string | null> {
  const db = await getDb();
  const rows = await db.select<{ value: string }[]>("SELECT value FROM settings WHERE key = $1", [key]);
  return rows[0]?.value ?? null;
}
