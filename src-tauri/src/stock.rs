//! Writes that change stock. Each one runs in a single transaction so that
//! `products.stock_qty` and its `stock_movements` row are saved together or not at all.
//!
//! These run on the SQL plugin's own connection pool, which is opened by
//! `getDb()` in `src/lib/db.ts` when the app starts.

use serde::Deserialize;
use sqlx::{Pool, Sqlite};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::DB_URL;

fn db_error(err: sqlx::Error) -> String {
    err.to_string()
}

async fn pool(instances: &DbInstances) -> Result<Pool<Sqlite>, String> {
    instances
        .0
        .read()
        .await
        .get(DB_URL)
        .and_then(|db| match db {
            DbPool::Sqlite(pool) => Some(pool.clone()),
            #[allow(unreachable_patterns)]
            _ => None,
        })
        .ok_or_else(|| "The database is not open yet.".to_string())
}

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
}

/// Creates a product. Opening stock, if any, is logged as a stock movement.
#[tauri::command]
pub async fn create_product(db: State<'_, DbInstances>, product: NewProduct) -> Result<i64, String> {
    insert_product(&pool(&db).await?, product).await
}

async fn insert_product(pool: &Pool<Sqlite>, product: NewProduct) -> Result<i64, String> {
    if product.name.trim().is_empty() {
        return Err("A product needs a name.".into());
    }
    if product.cost_price < 0 || product.sell_price < 0 || product.low_stock_at < 0 || product.opening_stock < 0 {
        return Err("Prices and quantities cannot be negative.".into());
    }

    let mut tx = pool.begin().await.map_err(db_error)?;

    let product_id = sqlx::query(
        "INSERT INTO products (barcode, name, category_id, cost_price, sell_price, stock_qty, low_stock_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&product.barcode)
    .bind(product.name.trim())
    .bind(product.category_id)
    .bind(product.cost_price)
    .bind(product.sell_price)
    .bind(product.opening_stock)
    .bind(product.low_stock_at)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?
    .last_insert_rowid();

    if product.opening_stock > 0 {
        sqlx::query(
            "INSERT INTO stock_movements (product_id, change_qty, reason, note)
             VALUES (?, ?, 'adjustment', 'Opening stock')",
        )
        .bind(product_id)
        .bind(product.opening_stock)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    }

    tx.commit().await.map_err(db_error)?;
    Ok(product_id)
}

const ADJUSTMENT_REASONS: [&str; 4] = ["purchase", "return", "damage", "adjustment"];

/// Changes a product's stock by `change_qty` and logs why. Returns the new stock.
/// Refuses a change that would take stock below zero.
#[tauri::command]
pub async fn adjust_stock(
    db: State<'_, DbInstances>,
    product_id: i64,
    change_qty: i64,
    reason: String,
    note: Option<String>,
) -> Result<i64, String> {
    apply_adjustment(&pool(&db).await?, product_id, change_qty, &reason, note).await
}

async fn apply_adjustment(
    pool: &Pool<Sqlite>,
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
        "INSERT INTO stock_movements (product_id, change_qty, reason, note) VALUES (?, ?, ?, ?)",
    )
    .bind(product_id)
    .bind(change_qty)
    .bind(reason)
    .bind(&note)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?;

    tx.commit().await.map_err(db_error)?;
    Ok(new_qty)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    /// A fresh in-memory database with the real schema. One connection, so it is one database.
    async fn test_db() -> Pool<Sqlite> {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../migrations/001_schema.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    fn product(barcode: Option<&str>, opening_stock: i64) -> NewProduct {
        NewProduct {
            barcode: barcode.map(str::to_string),
            name: "  Soap  ".into(),
            category_id: None,
            cost_price: 9000,
            sell_price: 12500,
            low_stock_at: 5,
            opening_stock,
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
            let id = insert_product(&db, product(Some("111"), 24)).await.unwrap();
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
            let id = insert_product(&db, product(None, 0)).await.unwrap();
            assert_eq!(stock(&db, id).await, 0);
            assert!(movements(&db, id).await.is_empty());
        });
    }

    #[test]
    fn duplicate_barcode_is_refused_and_saves_nothing() {
        run(async {
            let db = test_db().await;
            insert_product(&db, product(Some("111"), 1)).await.unwrap();
            let err = insert_product(&db, product(Some("111"), 5)).await.unwrap_err();
            assert!(err.contains("UNIQUE constraint failed: products.barcode"), "{err}");
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM stock_movements").fetch_one(&db).await.unwrap();
            assert_eq!(count, 1);
            // Several products may have no barcode.
            insert_product(&db, product(None, 0)).await.unwrap();
            insert_product(&db, product(None, 0)).await.unwrap();
        });
    }

    #[test]
    fn negative_values_are_refused() {
        run(async {
            let db = test_db().await;
            assert!(insert_product(&db, product(None, -1)).await.is_err());
            let mut p = product(None, 0);
            p.sell_price = -1;
            assert!(insert_product(&db, p).await.is_err());
        });
    }

    #[test]
    fn adjustment_updates_stock_and_logs_it() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, product(None, 10)).await.unwrap();
            assert_eq!(apply_adjustment(&db, id, 5, "purchase", Some(" INV-42 ".into())).await, Ok(15));
            assert_eq!(apply_adjustment(&db, id, -3, "damage", Some("  ".into())).await, Ok(12));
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
            let id = insert_product(&db, product(None, 2)).await.unwrap();
            assert!(apply_adjustment(&db, id, -3, "damage", None).await.is_err());
            assert_eq!(stock(&db, id).await, 2);
            assert_eq!(movements(&db, id).await.len(), 1);
        });
    }

    #[test]
    fn bad_adjustments_are_refused() {
        run(async {
            let db = test_db().await;
            let id = insert_product(&db, product(None, 2)).await.unwrap();
            assert!(apply_adjustment(&db, id, 0, "purchase", None).await.is_err());
            assert!(apply_adjustment(&db, id, 1, "sale", None).await.is_err());
            assert!(apply_adjustment(&db, 999, 1, "purchase", None).await.is_err());
            assert_eq!(stock(&db, id).await, 2);
            assert_eq!(movements(&db, id).await.len(), 1);
        });
    }

    #[test]
    fn deleting_a_category_keeps_its_products() {
        run(async {
            let db = test_db().await;
            sqlx::query("INSERT INTO categories (id, name) VALUES (1, 'Dairy')").execute(&db).await.unwrap();
            let mut p = product(None, 0);
            p.category_id = Some(1);
            let id = insert_product(&db, p).await.unwrap();
            sqlx::query("DELETE FROM categories WHERE id = 1").execute(&db).await.unwrap();
            let cat: Option<i64> = sqlx::query_scalar("SELECT category_id FROM products WHERE id = ?").bind(id).fetch_one(&db).await.unwrap();
            assert_eq!(cat, None);
        });
    }
}
