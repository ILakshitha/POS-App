//! Reports that must be enforced here, not just hidden in the UI: profit (cost
//! prices are admin only). Also saving report CSVs, since that writes files.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::{Pool, Sqlite};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_sql::DbInstances;

use crate::auth::Session;
use crate::db::{db_error, pool};

/// "YYYY-MM-DD", checked so it can be compared with SQLite dates.
pub(crate) fn check_date(date: &str) -> Result<(), String> {
    let b = date.as_bytes();
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    if b.len() == 10 && b[4] == b'-' && b[7] == b'-' && digits(0..4) && digits(5..7) && digits(8..10) {
        let month: u32 = date[5..7].parse().unwrap_or(0);
        let day: u32 = date[8..10].parse().unwrap_or(0);
        if (1..=12).contains(&month) && (1..=31).contains(&day) {
            return Ok(());
        }
    }
    Err(format!("Not a date: {date}"))
}

fn check_range(from: &str, to: &str) -> Result<(), String> {
    check_date(from)?;
    check_date(to)?;
    if from > to {
        return Err("The start date is after the end date.".into());
    }
    Ok(())
}

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfitDay {
    pub day: String,
    pub sale_count: i64,
    /// Sales after discounts, without tax, less refunds (also without tax). Cents.
    pub revenue: i64,
    /// Cost of the units sold, less the cost of units returned.
    pub cost: i64,
    pub profit: i64,
    /// Profit as basis points of revenue (2500 = 25%). None when there is no revenue.
    pub margin_bp: Option<i64>,
}

/// Profit as basis points of revenue, rounded half away from zero.
pub(crate) fn margin_bp(profit: i64, revenue: i64) -> Option<i64> {
    if revenue <= 0 {
        return None;
    }
    let (p, r) = (profit as i128 * 10000, revenue as i128);
    let rounded = if p >= 0 { (2 * p + r) / (2 * r) } else { -((-2 * p + r) / (2 * r)) };
    Some(rounded as i64)
}

/// Daily figures to merge: (day, value). Days with only refunds still appear.
#[derive(Default)]
pub(crate) struct ProfitParts {
    pub sales: Vec<(String, i64, i64)>, // day, count, revenue
    pub cost: Vec<(String, i64)>,
    pub refunds: Vec<(String, i64)>,
    pub returned_cost: Vec<(String, i64)>,
}

/// Merges the parts into one row per day, oldest first.
pub(crate) fn merge_profit(parts: ProfitParts) -> Vec<ProfitDay> {
    fn at<'a>(days: &'a mut BTreeMap<String, ProfitDay>, day: &str) -> &'a mut ProfitDay {
        days.entry(day.to_string()).or_insert_with(|| ProfitDay { day: day.to_string(), ..Default::default() })
    }
    let mut days: BTreeMap<String, ProfitDay> = BTreeMap::new();
    for (day, count, revenue) in &parts.sales {
        let d = at(&mut days, day);
        d.sale_count += count;
        d.revenue += revenue;
    }
    for (day, cost) in &parts.cost {
        at(&mut days, day).cost += cost;
    }
    for (day, refund) in &parts.refunds {
        at(&mut days, day).revenue -= refund;
    }
    for (day, cost) in &parts.returned_cost {
        at(&mut days, day).cost -= cost;
    }
    days.into_values()
        .map(|mut d| {
            d.profit = d.revenue - d.cost;
            d.margin_bp = margin_bp(d.profit, d.revenue);
            d
        })
        .collect()
}

/// Admin only: revenue, cost and profit for each day from `from` to `to` (inclusive).
#[tauri::command]
pub async fn profit_report(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    from: String,
    to: String,
) -> Result<Vec<ProfitDay>, String> {
    session.require_admin()?;
    load_profit(&pool(&db).await?, &from, &to).await
}

pub(crate) async fn load_profit(pool: &Pool<Sqlite>, from: &str, to: &str) -> Result<Vec<ProfitDay>, String> {
    check_range(from, to)?;
    // created_at is local time "YYYY-MM-DD HH:MM:SS": compare as text, which uses the index.
    let sales = sqlx::query_as(
        "SELECT substr(created_at, 1, 10), COUNT(*), SUM(grand_total - tax_total)
         FROM sales
         WHERE status <> 'voided' AND created_at >= ? AND created_at < date(?, '+1 day')
         GROUP BY 1",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
    .map_err(db_error)?;
    let cost = sqlx::query_as(
        "SELECT substr(s.created_at, 1, 10), SUM(si.qty * COALESCE(si.unit_cost, p.cost_price))
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         JOIN products p ON p.id = si.product_id
         WHERE s.status <> 'voided' AND s.created_at >= ? AND s.created_at < date(?, '+1 day')
         GROUP BY 1",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
    .map_err(db_error)?;
    let refunds = sqlx::query_as(
        "SELECT substr(created_at, 1, 10), SUM(amount - tax_amount)
         FROM refunds
         WHERE created_at >= ? AND created_at < date(?, '+1 day')
         GROUP BY 1",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
    .map_err(db_error)?;
    let returned_cost = sqlx::query_as(
        "SELECT substr(r.created_at, 1, 10), SUM(ri.qty * COALESCE(si.unit_cost, p.cost_price))
         FROM refund_items ri
         JOIN refunds r ON r.id = ri.refund_id
         JOIN sale_items si ON si.id = ri.sale_item_id
         JOIN products p ON p.id = si.product_id
         WHERE r.created_at >= ? AND r.created_at < date(?, '+1 day')
         GROUP BY 1",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
    .map_err(db_error)?;
    Ok(merge_profit(ProfitParts { sales, cost, refunds, returned_cost }))
}

// ---------- Product performance (admin only) ----------

/// An item's share of the bill without tax, after the bill discount, for the
/// units not returned: line_total * (subtotal - discount) / subtotal * kept / qty,
/// rounded half up. Bill discounts are spread over items in proportion to their totals.
pub(crate) fn item_revenue(line_total: i64, qty: i64, returned: i64, subtotal: i64, discount: i64) -> i64 {
    let kept = (qty - returned).max(0);
    if qty <= 0 || subtotal <= 0 || kept == 0 {
        return 0;
    }
    let num = line_total as i128 * (subtotal - discount) as i128 * kept as i128;
    let den = subtotal as i128 * qty as i128;
    ((2 * num + den) / (2 * den)) as i64
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductPerformance {
    pub product_id: i64,
    pub name: String,
    pub barcode: Option<String>,
    pub category: Option<String>,
    pub supplier: Option<String>,
    pub is_active: bool,
    pub stock_qty: i64,
    /// Current cost price: stock_qty * cost_price is the money tied up in stock.
    pub cost_price: i64,
    /// In the range: units sold less units returned (by sale date).
    pub qty_sold: i64,
    /// Without tax, after discounts.
    pub revenue: i64,
    pub cost: i64,
    pub profit: i64,
    pub margin_bp: Option<i64>,
    /// The latest sale of this product ever (not voided), "YYYY-MM-DD HH:MM:SS".
    pub last_sold_at: Option<String>,
    pub created_at: String,
}

/// Admin only: sales, cost and profit per product for sales made from `from`
/// to `to`, with stock and the last sale date for every product that is active,
/// in stock, or sold in the range.
#[tauri::command]
pub async fn product_performance(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    from: String,
    to: String,
) -> Result<Vec<ProductPerformance>, String> {
    session.require_admin()?;
    load_product_performance(&pool(&db).await?, &from, &to).await
}

pub(crate) async fn load_product_performance(pool: &Pool<Sqlite>, from: &str, to: &str) -> Result<Vec<ProductPerformance>, String> {
    check_range(from, to)?;
    type ProductRow = (i64, String, Option<String>, Option<String>, Option<String>, bool, i64, i64, String, Option<String>);
    let products: Vec<ProductRow> = sqlx::query_as(
        "SELECT p.id, p.name, p.barcode, c.name, p.supplier, p.is_active, p.stock_qty, p.cost_price, p.created_at,
                (SELECT MAX(s.created_at) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                  WHERE si.product_id = p.id AND s.status <> 'voided')
         FROM products p LEFT JOIN categories c ON c.id = p.category_id
         ORDER BY p.name COLLATE NOCASE",
    )
    .fetch_all(pool)
    .await
    .map_err(db_error)?;

    // (product, line total, qty, returned, unit cost, bill subtotal, bill discount)
    type ItemRow = (i64, i64, i64, i64, i64, i64, i64);
    let items: Vec<ItemRow> = sqlx::query_as(
        "SELECT si.product_id, si.line_total, si.qty,
                COALESCE((SELECT SUM(ri.qty) FROM refund_items ri WHERE ri.sale_item_id = si.id), 0),
                COALESCE(si.unit_cost, p.cost_price), s.subtotal, s.discount_total
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         JOIN products p ON p.id = si.product_id
         WHERE s.status <> 'voided' AND s.created_at >= ? AND s.created_at < date(?, '+1 day')",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
    .map_err(db_error)?;

    let mut sold: BTreeMap<i64, (i64, i64, i64)> = BTreeMap::new(); // qty, revenue, cost
    for (product_id, line_total, qty, returned, unit_cost, subtotal, discount) in items {
        let kept = (qty - returned).max(0);
        let entry = sold.entry(product_id).or_default();
        entry.0 += kept;
        entry.1 += item_revenue(line_total, qty, returned, subtotal, discount);
        entry.2 += kept * unit_cost;
    }

    Ok(products
        .into_iter()
        .filter_map(|(id, name, barcode, category, supplier, is_active, stock_qty, cost_price, created_at, last_sold_at)| {
            let (qty_sold, revenue, cost) = sold.get(&id).copied().unwrap_or_default();
            if !is_active && stock_qty <= 0 && !sold.contains_key(&id) {
                return None;
            }
            Some(ProductPerformance {
                product_id: id,
                name,
                barcode,
                category,
                supplier,
                is_active,
                stock_qty,
                cost_price,
                qty_sold,
                revenue,
                cost,
                profit: revenue - cost,
                margin_bp: margin_bp(revenue - cost, revenue),
                last_sold_at,
                created_at,
            })
        })
        .collect())
}

// ---------- Saving CSV files ----------

/// A safe file name: letters, digits, dot, dash and underscore, ending in .csv.
pub(crate) fn clean_csv_name(name: &str) -> Result<String, String> {
    let stem = name.strip_suffix(".csv").unwrap_or(name);
    let cleaned: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' })
        .collect();
    let cleaned = cleaned.trim_matches(|c| c == '.' || c == '-').to_string();
    if cleaned.is_empty() || cleaned.len() > 100 {
        return Err("Not a valid file name.".into());
    }
    Ok(format!("{cleaned}.csv"))
}

/// `dir/name`, or `dir/name (2).csv` and so on if that file exists.
pub(crate) fn free_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let stem = name.trim_end_matches(".csv");
    (2..)
        .map(|n| dir.join(format!("{stem} ({n}).csv")))
        .find(|p| !p.exists())
        .expect("some name is free")
}

/// Saves a report to the Downloads folder (or Documents, or home) and returns the full path.
/// The CSV starts with a byte order mark so Excel reads it as UTF-8.
#[tauri::command]
pub async fn save_csv(app: AppHandle, session: State<'_, Session>, file_name: String, content: String) -> Result<String, String> {
    session.require_user()?;
    let name = clean_csv_name(&file_name)?;
    let paths = app.path();
    let dir = paths
        .download_dir()
        .or_else(|_| paths.document_dir())
        .or_else(|_| paths.home_dir())
        .map_err(|e| format!("Could not find a folder to save to: {e}"))?;
    tauri::async_runtime::spawn_blocking(move || write_csv(&dir, &name, &content))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn write_csv(dir: &Path, name: &str, content: &str) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let path = free_path(dir, name);
    let mut bytes = Vec::with_capacity(content.len() + 3);
    bytes.extend_from_slice(b"\xEF\xBB\xBF");
    bytes.extend_from_slice(content.as_bytes());
    std::fs::write(&path, bytes).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    Ok(path.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::refunds::{save_refund, RefundInput, RefundItemInput};
    use crate::sales::{PaymentInput, SaleInput, SaleLineInput, save_sale};
    use crate::test_db_with_shift;
    use crate::auth::SessionUser;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    #[test]
    fn dates() {
        for ok in ["2026-12-18", "2026-01-01", "2026-02-31"] {
            assert!(check_date(ok).is_ok(), "{ok}");
        }
        for bad in ["", "2026-1-01", "2026-13-01", "2026-12-00", "18-12-2026", "2026-12-18'--"] {
            assert!(check_date(bad).is_err(), "{bad}");
        }
        assert!(check_range("2026-12-01", "2026-12-18").is_ok());
        assert!(check_range("2026-12-18", "2026-12-01").is_err());
    }

    #[test]
    fn margins() {
        assert_eq!(margin_bp(2500, 10000), Some(2500));
        assert_eq!(margin_bp(1, 3), Some(3333));
        assert_eq!(margin_bp(2, 3), Some(6667));
        assert_eq!(margin_bp(-2, 3), Some(-6667));
        assert_eq!(margin_bp(100, 0), None);
    }

    #[test]
    fn item_revenue_spreads_the_bill_discount() {
        // Rs 100 line on a Rs 400 bill with Rs 40 off: the line gets Rs 10 off.
        assert_eq!(item_revenue(10000, 4, 0, 40000, 4000), 9000);
        // One of four units returned.
        assert_eq!(item_revenue(10000, 4, 1, 40000, 4000), 6750);
        // Rounds half up: 100 * 2/3 = 66.67.
        assert_eq!(item_revenue(100, 1, 0, 300, 100), 67);
        assert_eq!(item_revenue(100, 2, 2, 300, 0), 0);
        assert_eq!(item_revenue(0, 1, 0, 0, 0), 0);
    }

    #[test]
    fn performance_per_product() {
        run(async {
            let db = test_db_with_shift().await;
            let pen = sqlx::query("INSERT INTO products (name, cost_price, sell_price, stock_qty, supplier) VALUES ('Pen', 60, 100, 10, 'Atlas')")
                .execute(&db).await.unwrap().last_insert_rowid();
            let ink = sqlx::query("INSERT INTO products (name, cost_price, sell_price, stock_qty) VALUES ('Ink', 150, 200, 5)")
                .execute(&db).await.unwrap().last_insert_rowid();
            sqlx::query("INSERT INTO products (name, cost_price, sell_price, stock_qty, is_active) VALUES ('Old', 10, 20, 0, 0)")
                .execute(&db).await.unwrap();
            // 3 pens (300) + bill discount 30 = 270.
            save_sale(&db, SaleInput {
                user_id: 1,
                shift_id: 1,
                lines: vec![SaleLineInput { product_id: pen, qty: 3, unit_price: 100, line_discount: 0 }],
                bill_discount: 30,
                payments: vec![PaymentInput { method: "cash".into(), amount: 270, reference: None }],
                customer_id: None,
                expected_total: 270,
            }).await.unwrap();

            let today: String = sqlx::query_scalar("SELECT date('now', 'localtime')").fetch_one(&db).await.unwrap();
            let rows = load_product_performance(&db, &today, &today).await.unwrap();
            // The inactive product with no stock and no sales is left out.
            assert_eq!(rows.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Ink", "Pen"]);
            let p = rows.iter().find(|r| r.product_id == pen).unwrap();
            assert_eq!((p.qty_sold, p.revenue, p.cost, p.profit, p.margin_bp), (3, 270, 180, 90, Some(3333)));
            assert_eq!(p.supplier.as_deref(), Some("Atlas"));
            assert!(p.last_sold_at.as_deref().unwrap().starts_with(&today));
            let i = rows.iter().find(|r| r.product_id == ink).unwrap();
            assert_eq!((i.qty_sold, i.revenue, i.last_sold_at.clone(), i.stock_qty, i.cost_price), (0, 0, None, 5, 150));

            // Outside the range: no sales, but the last sale date is still known.
            let old = load_product_performance(&db, "2020-01-01", "2020-01-31").await.unwrap();
            let p = old.iter().find(|r| r.product_id == pen).unwrap();
            assert_eq!((p.qty_sold, p.revenue), (0, 0));
            assert!(p.last_sold_at.is_some());
        });
    }

    #[test]
    fn merges_days() {
        let parts = ProfitParts {
            sales: vec![("2026-12-01".into(), 2, 10000), ("2026-12-02".into(), 1, 5000)],
            cost: vec![("2026-12-01".into(), 6000), ("2026-12-02".into(), 3000)],
            refunds: vec![("2026-12-02".into(), 1000), ("2026-12-03".into(), 500)],
            returned_cost: vec![("2026-12-03".into(), 300)],
        };
        let days = merge_profit(parts);
        assert_eq!(days.len(), 3);
        assert_eq!((days[0].revenue, days[0].cost, days[0].profit, days[0].margin_bp), (10000, 6000, 4000, Some(4000)));
        assert_eq!((days[1].revenue, days[1].profit), (4000, 1000));
        // A day with only a refund: negative revenue and profit, no margin.
        assert_eq!((days[2].sale_count, days[2].revenue, days[2].cost, days[2].profit, days[2].margin_bp), (0, -500, -300, -200, None));
    }

    #[test]
    fn profit_from_saved_sales_and_refunds() {
        run(async {
            let db = test_db_with_shift().await;
            // Cost 60, price 100, 10% tax.
            sqlx::query("UPDATE settings SET value = '1000' WHERE key = 'tax_rate_bp'").execute(&db).await.unwrap();
            let id = sqlx::query("INSERT INTO products (name, cost_price, sell_price, stock_qty) VALUES ('Pen', 60, 100, 10)")
                .execute(&db).await.unwrap().last_insert_rowid();
            let sale = save_sale(&db, SaleInput {
                user_id: 1,
                shift_id: 1,
                lines: vec![SaleLineInput { product_id: id, qty: 4, unit_price: 100, line_discount: 0 }],
                bill_discount: 0,
                payments: vec![PaymentInput { method: "cash".into(), amount: 440, reference: None }],
                customer_id: None,
                expected_total: 440,
            }).await.unwrap();
            // The cost changes later: the report keeps the cost at the time of sale.
            sqlx::query("UPDATE products SET cost_price = 90").execute(&db).await.unwrap();
            let item: i64 = sqlx::query_scalar("SELECT id FROM sale_items").fetch_one(&db).await.unwrap();
            let admin = SessionUser { id: 1, name: "Owner".into(), role: "admin".into() };
            save_refund(&db, &admin, &RefundInput {
                sale_id: sale.sale_id,
                items: vec![RefundItemInput { sale_item_id: item, qty: 1 }],
                method: "cash".into(),
                reason: "Broken".into(),
                expected_amount: 110,
            }).await.unwrap();

            let today: String = sqlx::query_scalar("SELECT date('now', 'localtime')").fetch_one(&db).await.unwrap();
            let days = load_profit(&db, &today, &today).await.unwrap();
            assert_eq!(days.len(), 1);
            let d = &days[0];
            assert_eq!(d.sale_count, 1);
            assert_eq!(d.revenue, 400 - 100); // without tax, less the refund without tax
            assert_eq!(d.cost, 240 - 60);
            assert_eq!(d.profit, 120);
            assert_eq!(d.margin_bp, Some(4000));

            assert!(load_profit(&db, "2000-01-01", "2000-01-31").await.unwrap().is_empty());
            assert!(load_profit(&db, "bad", &today).await.is_err());
        });
    }

    #[test]
    fn csv_names_and_files() {
        assert_eq!(clean_csv_name("sales-2026-12-01_2026-12-18.csv").unwrap(), "sales-2026-12-01_2026-12-18.csv");
        assert_eq!(clean_csv_name("../../etc/passwd").unwrap(), "etc-passwd.csv");
        assert_eq!(clean_csv_name("best sellers").unwrap(), "best-sellers.csv");
        assert!(clean_csv_name("..").is_err());
        assert!(clean_csv_name("").is_err());

        let dir = std::env::temp_dir().join(format!("pos-csv-test-{}", std::process::id()));
        let first = write_csv(&dir, "r.csv", "a,b\n1,2\n").unwrap();
        let second = write_csv(&dir, "r.csv", "x\n").unwrap();
        assert!(first.ends_with("r.csv") && second.ends_with("r (2).csv"));
        let bytes = std::fs::read(&first).unwrap();
        assert_eq!(&bytes[..3], b"\xEF\xBB\xBF");
        assert_eq!(&bytes[3..], b"a,b\n1,2\n");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
