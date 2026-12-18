//! Writes that change stock. Each one runs in a single transaction so that
//! `products.stock_qty` and its `stock_movements` row are saved together or not at all.
//!
//! These run on the SQL plugin's own connection pool, which is opened by
//! `getDb()` in `src/lib/db.ts` when the app starts.

use serde::Deserialize;
use sqlx::{Pool, Sqlite, SqliteConnection};
use tauri::State;
use tauri_plugin_sql::DbInstances;

use crate::auth::Session;
use crate::db::{db_error, pool};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewProduct {
    barcode: Option<String>,
    name: String,
    category_id: Option<i64>,
    cost_price: i64,
    sell_price: i64,
    low_stock_at: i64,
    opening_stock: i64,
    /// Who it is bought from, for the reorder list.
    #[serde(default)]
    supplier: Option<String>,
}

/// Trimmed, with an empty name stored as NULL.
fn clean_supplier(s: Option<&str>) -> Option<String> {
    s.map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|s| !s.is_empty())
}

/// Creates a product. Opening stock, if any, is logged as a stock movement.
#[tauri::command]
pub async fn create_product(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    product: NewProduct,
) -> Result<i64, String> {
    let user = session.require_admin()?;
    insert_product(&pool(&db).await?, user.id, product).await
}

async fn insert_product(pool: &Pool<Sqlite>, user_id: i64, product: NewProduct) -> Result<i64, String> {
    let mut tx = pool.begin().await.map_err(db_error)?;
    let id = insert_product_in(&mut tx, user_id, &product, "Opening stock").await?;
    tx.commit().await.map_err(db_error)?;
    Ok(id)
}

/// Inserts one product, and its opening stock movement if any, inside the caller's transaction.
async fn insert_product_in(
    conn: &mut SqliteConnection,
    user_id: i64,
    product: &NewProduct,
    stock_note: &str,
) -> Result<i64, String> {
    check_details(&product.name, product.cost_price, product.sell_price, product.low_stock_at)?;
    if product.opening_stock < 0 {
        return Err("Prices and quantities cannot be negative.".into());
    }

    let product_id = sqlx::query(
        "INSERT INTO products (barcode, name, category_id, cost_price, sell_price, stock_qty, low_stock_at, supplier)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&product.barcode)
    .bind(product.name.trim())
    .bind(product.category_id)
    .bind(product.cost_price)
    .bind(product.sell_price)
    .bind(product.opening_stock)
    .bind(product.low_stock_at)
    .bind(clean_supplier(product.supplier.as_deref()))
    .execute(&mut *conn)
    .await
    .map_err(db_error)?
    .last_insert_rowid();

    if product.opening_stock > 0 {
        sqlx::query(
            "INSERT INTO stock_movements (product_id, change_qty, reason, note, user_id)
             VALUES (?, ?, 'adjustment', ?, ?)",
        )
        .bind(product_id)
        .bind(product.opening_stock)
        .bind(stock_note)
        .bind(user_id)
        .execute(&mut *conn)
        .await
        .map_err(db_error)?;
    }

    Ok(product_id)
}

fn check_details(name: &str, cost_price: i64, sell_price: i64, low_stock_at: i64) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("A product needs a name.".into());
    }
    if cost_price < 0 || sell_price < 0 || low_stock_at < 0 {
        return Err("Prices and quantities cannot be negative.".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductUpdate {
    id: i64,
    barcode: Option<String>,
    name: String,
    category_id: Option<i64>,
    cost_price: i64,
    sell_price: i64,
    low_stock_at: i64,
    is_active: bool,
    #[serde(default)]
    supplier: Option<String>,
}

/// Edits a product's details, prices and active flag: admin only. Stock is not
/// changed here (that goes through `adjust_stock`), and products are never deleted.
#[tauri::command]
pub async fn update_product(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    product: ProductUpdate,
) -> Result<(), String> {
    session.require_admin()?;
    save_product_details(&pool(&db).await?, &product).await
}

async fn save_product_details(pool: &Pool<Sqlite>, p: &ProductUpdate) -> Result<(), String> {
    check_details(&p.name, p.cost_price, p.sell_price, p.low_stock_at)?;
    let found = sqlx::query(
        "UPDATE products
         SET barcode = ?, name = ?, category_id = ?, cost_price = ?, sell_price = ?,
             low_stock_at = ?, is_active = ?, supplier = ?, updated_at = datetime('now', 'localtime')
         WHERE id = ?",
    )
    .bind(&p.barcode)
    .bind(p.name.trim())
    .bind(p.category_id)
    .bind(p.cost_price)
    .bind(p.sell_price)
    .bind(p.low_stock_at)
    .bind(p.is_active)
    .bind(clean_supplier(p.supplier.as_deref()))
    .bind(p.id)
    .execute(pool)
    .await
    .map_err(db_error)?
    .rows_affected();
    if found == 0 {
        return Err("That product no longer exists.".into());
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProduct {
    barcode: Option<String>,
    name: String,
    /// Category name: matched ignoring case, created if it does not exist.
    category: Option<String>,
    cost_price: i64,
    sell_price: i64,
    low_stock_at: i64,
    opening_stock: i64,
    #[serde(default)]
    supplier: Option<String>,
}

/// Imports products from a CSV, all or nothing: if any product fails, nothing is saved.
/// Returns how many products were imported.
#[tauri::command]
pub async fn import_products(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    products: Vec<ImportProduct>,
) -> Result<usize, String> {
    let user = session.require_admin()?;
    import_all(&pool(&db).await?, user.id, products).await
}

async fn import_all(pool: &Pool<Sqlite>, user_id: i64, products: Vec<ImportProduct>) -> Result<usize, String> {
    let mut tx = pool.begin().await.map_err(db_error)?;

    for (index, p) in products.iter().enumerate() {
        let category_id = match p.category.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
            Some(name) => Some(category_id_for(&mut tx, name).await?),
            None => None,
        };
        let product = NewProduct {
            barcode: p.barcode.clone(),
            name: p.name.clone(),
            category_id,
            cost_price: p.cost_price,
            sell_price: p.sell_price,
            low_stock_at: p.low_stock_at,
            opening_stock: p.opening_stock,
            supplier: p.supplier.clone(),
        };
        insert_product_in(&mut tx, user_id, &product, "CSV import")
            .await
            .map_err(|err| format!("Nothing was imported. Product {} ({}): {err}", index + 1, p.name.trim()))?;
    }

    tx.commit().await.map_err(db_error)?;
    Ok(products.len())
}

/// Finds a category by name, ignoring case, or creates it.
async fn category_id_for(conn: &mut SqliteConnection, name: &str) -> Result<i64, String> {
    let existing: Option<i64> = sqlx::query_scalar("SELECT id FROM categories WHERE name = ? COLLATE NOCASE LIMIT 1")
        .bind(name)
        .fetch_optional(&mut *conn)
        .await
        .map_err(db_error)?;
    match existing {
        Some(id) => Ok(id),
        None => Ok(sqlx::query("INSERT INTO categories (name) VALUES (?)")
            .bind(name)
            .execute(&mut *conn)
            .await
            .map_err(db_error)?
            .last_insert_rowid()),
    }
}

const ADJUSTMENT_REASONS: [&str; 4] = ["purchase", "return", "damage", "adjustment"];

/// Changes a product's stock by `change_qty` and logs why. Returns the new stock.
/// Refuses a change that would take stock below zero.
#[tauri::command]
pub async fn adjust_stock(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    product_id: i64,
    change_qty: i64,
    reason: String,
    note: Option<String>,
) -> Result<i64, String> {
    let user = session.require_user()?;
    apply_adjustment(&pool(&db).await?, user.id, product_id, change_qty, &reason, note).await
}

async fn apply_adjustment(
    pool: &Pool<Sqlite>,
    user_id: i64,
    product_id: i64,
    change_qty: i64,
    reason: &str,
    note: Option<String>,
) -> Result<i64, String> {
    if change_qty == 0 {
        return Err("The stock change cannot be zero.".into());
    }
    if !ADJUSTMENT_REASONS.contains(&reason) {
        return Err(format!("Unknown stock adjustment reason: {reason}"));
    }
    let note = note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());

    let mut tx = pool.begin().await.map_err(db_error)?;

    let new_qty: Option<i64> = sqlx::query_scalar(
        "UPDATE products
         SET stock_qty = stock_qty + ?, updated_at = datetime('now', 'localtime')
         WHERE id = ?
         RETURNING stock_qty",
    )
    .bind(change_qty)
    .bind(product_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_error)?;

    let new_qty = new_qty.ok_or("That product no longer exists.")?;
    if new_qty < 0 {
        // Dropping `tx` without committing rolls the update back.
        return Err(format!("Stock would go below zero ({new_qty})."));
    }

    sqlx::query(
        "INSERT INTO stock_movements (product_id, change_qty, reason, note, user_id) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(product_id)
    .bind(change_qty)
    .bind(reason)
    .bind(&note)
    .bind(user_id)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?;

    tx.commit().await.map_err(db_error)?;
    Ok(new_qty)
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::test_db;

    fn product(barcode: Option<&str>, opening_stock: i64) -> NewProduct {
        NewProduct {
            barcode: barcode.map(str::to_string),
            name: "  Soap  ".into(),
            category_id: None,
            cost_price: 9000,
            sell_price: 12500,
            low_stock_at: 5,
            opening_stock,
            supplier: None,
        }
    }

    async fn stock(pool: &Pool<Sqlite>, id: i64) -> i64 {
        sqlx::query_scalar("SELECT stock_qty FROM products WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    async fn movements(pool: &Pool<Sqlite>, id: i64) -> Vec<(i64, String, Option<String>)> {
        sqlx::query_as("SELECT change_qty, reason, note FROM stock_movements WHERE product_id = ? ORDER BY id")
            .bind(id)
            .fetch_all(pool)
            .await
            .unwrap()
    }

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    #[test]
    fn opening_stock_is_logged() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, 1, product(Some("111"), 24)).await.unwrap();
            assert_eq!(stock(&db, id).await, 24);
            assert_eq!(movements(&db, id).await, vec![(24, "adjustment".into(), Some("Opening stock".into()))]);
            let name: String = sqlx::query_scalar("SELECT name FROM products WHERE id = ?").bind(id).fetch_one(&db).await.unwrap();
            assert_eq!(name, "Soap");
        });
    }

    #[test]
    fn zero_opening_stock_logs_nothing() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, 1, product(None, 0)).await.unwrap();
            assert_eq!(stock(&db, id).await, 0);
            assert!(movements(&db, id).await.is_empty());
        });
    }

    #[test]
    fn duplicate_barcode_is_refused_and_saves_nothing() {
        run(async {
            let db = test_db().await;
            insert_product(&db, 1, product(Some("111"), 1)).await.unwrap();
            let err = insert_product(&db, 1, product(Some("111"), 5)).await.unwrap_err();
            assert!(err.contains("UNIQUE constraint failed: products.barcode"), "{err}");
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM stock_movements").fetch_one(&db).await.unwrap();
            assert_eq!(count, 1);
            // Several products may have no barcode.
            insert_product(&db, 1, product(None, 0)).await.unwrap();
            insert_product(&db, 1, product(None, 0)).await.unwrap();
        });
    }

    #[test]
    fn negative_values_are_refused() {
        run(async {
            let db = test_db().await;
            assert!(insert_product(&db, 1, product(None, -1)).await.is_err());
            let mut p = product(None, 0);
            p.sell_price = -1;
            assert!(insert_product(&db, 1, p).await.is_err());
        });
    }

    #[test]
    fn editing_a_product_keeps_its_stock() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, 1, product(Some("111"), 7)).await.unwrap();
            let edit = ProductUpdate {
                id,
                barcode: Some("222".into()),
                name: "  Renamed  ".into(),
                category_id: None,
                cost_price: 900,
                sell_price: 1500,
                low_stock_at: 3,
                is_active: false,
                supplier: Some("  Ceylon   Tea Co ".into()),
            };
            save_product_details(&db, &edit).await.unwrap();
            let row: (String, String, i64, i64, i64, bool, Option<String>) = sqlx::query_as(
                "SELECT barcode, name, cost_price, sell_price, stock_qty, is_active, supplier FROM products WHERE id = ?",
            )
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap();
            assert_eq!(row, ("222".into(), "Renamed".into(), 900, 1500, 7, false, Some("Ceylon Tea Co".into())));
            let blank = ProductUpdate { supplier: Some("   ".into()), ..edit.clone() };
            save_product_details(&db, &blank).await.unwrap();
            let supplier: Option<String> = sqlx::query_scalar("SELECT supplier FROM products WHERE id = ?").bind(id).fetch_one(&db).await.unwrap();
            assert_eq!(supplier, None);

            assert!(save_product_details(&db, &ProductUpdate { sell_price: -1, ..edit }).await.is_err());
        });
    }

    #[test]
    fn adjustment_updates_stock_and_logs_it() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, 1, product(None, 10)).await.unwrap();
            assert_eq!(apply_adjustment(&db, 1, id, 5, "purchase", Some(" INV-42 ".into())).await, Ok(15));
            assert_eq!(apply_adjustment(&db, 1, id, -3, "damage", Some("  ".into())).await, Ok(12));
            assert_eq!(stock(&db, id).await, 12);
            let log = movements(&db, id).await;
            assert_eq!(log[1], (5, "purchase".into(), Some("INV-42".into())));
            assert_eq!(log[2], (-3, "damage".into(), None));
        });
    }

    #[test]
    fn adjustment_below_zero_is_rolled_back() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, 1, product(None, 2)).await.unwrap();
            assert!(apply_adjustment(&db, 1, id, -3, "damage", None).await.is_err());
            assert_eq!(stock(&db, id).await, 2);
            assert_eq!(movements(&db, id).await.len(), 1);
        });
    }

    #[test]
    fn bad_adjustments_are_refused() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, 1, product(None, 2)).await.unwrap();
            assert!(apply_adjustment(&db, 1, id, 0, "purchase", None).await.is_err());
            assert!(apply_adjustment(&db, 1, id, 1, "sale", None).await.is_err());
            assert!(apply_adjustment(&db, 1, 999, 1, "purchase", None).await.is_err());
            assert_eq!(stock(&db, id).await, 2);
            assert_eq!(movements(&db, id).await.len(), 1);
        });
    }

    fn import_row(barcode: Option<&str>, name: &str, category: Option<&str>, stock: i64) -> ImportProduct {
        ImportProduct {
            barcode: barcode.map(str::to_string),
            name: name.into(),
            category: category.map(str::to_string),
            cost_price: 100,
            sell_price: 150,
            low_stock_at: 5,
            opening_stock: stock,
            supplier: None,
        }
    }

    #[test]
    fn import_saves_products_categories_and_stock() {
        run(async {
            let db = test_db().await;
            sqlx::query("INSERT INTO categories (name) VALUES ('Dairy')").execute(&db).await.unwrap();
            let rows = vec![
                import_row(Some("1"), "Milk", Some("dairy"), 10),
                import_row(Some("2"), "Chips", Some("Snacks"), 0),
                import_row(None, "Bread", Some("Snacks"), 3),
                import_row(None, "Loose rice", None, 0),
            ];
            assert_eq!(import_all(&db, 1, rows).await, Ok(4));

            let categories: Vec<String> = sqlx::query_scalar("SELECT name FROM categories ORDER BY name").fetch_all(&db).await.unwrap();
            assert_eq!(categories, vec!["Dairy", "Snacks"]);
            let milk_cat: String = sqlx::query_scalar(
                "SELECT c.name FROM products p JOIN categories c ON c.id = p.category_id WHERE p.name = 'Milk'",
            ).fetch_one(&db).await.unwrap();
            assert_eq!(milk_cat, "Dairy");

            let log: Vec<(i64, String)> = sqlx::query_as("SELECT change_qty, note FROM stock_movements ORDER BY id").fetch_all(&db).await.unwrap();
            assert_eq!(log, vec![(10, "CSV import".into()), (3, "CSV import".into())]);
        });
    }

    #[test]
    fn import_is_all_or_nothing() {
        run(async {
            let db = test_db().await;
            insert_product(&db, 1, product(Some("9"), 1)).await.unwrap();
            let rows = vec![
                import_row(Some("1"), "Milk", Some("New category"), 10),
                import_row(Some("9"), "Clash", None, 0),
            ];
            let err = import_all(&db, 1, rows).await.unwrap_err();
            assert!(err.contains("Nothing was imported. Product 2 (Clash)"), "{err}");
            let products: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM products").fetch_one(&db).await.unwrap();
            let categories: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM categories").fetch_one(&db).await.unwrap();
            let movements: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM stock_movements").fetch_one(&db).await.unwrap();
            assert_eq!((products, categories, movements), (1, 0, 1));
        });
    }

    #[test]
    fn deleting_a_category_keeps_its_products() {
        run(async {
            let db = test_db().await;
            sqlx::query("INSERT INTO categories (id, name) VALUES (1, 'Dairy')").execute(&db).await.unwrap();
            let mut p = product(None, 0);
            p.category_id = Some(1);
            let id = insert_product(&db, 1, p).await.unwrap();
            sqlx::query("DELETE FROM categories WHERE id = 1").execute(&db).await.unwrap();
            let cat: Option<i64> = sqlx::query_scalar("SELECT category_id FROM products WHERE id = ?").bind(id).fetch_one(&db).await.unwrap();
            assert_eq!(cat, None);
        });
    }
}
