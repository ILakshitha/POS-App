//! Saving a completed sale. Everything happens in ONE transaction: the sale, its
//! items, its payments, the stock movements and the stock levels are all saved,
//! or none of them are.
//!
//! The Sales page works out the totals with `src/lib/cart.ts`. This command does
//! not trust them: it reads prices and the tax rate from the database, works the
//! totals out again with the same rules, and refuses the sale if they differ.

use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite, SqliteConnection};
use tauri::State;
use tauri_plugin_sql::DbInstances;

use crate::auth::Session;
use crate::db::{db_error, pool};
use crate::shift::open_shift_id;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaleLineInput {
    pub product_id: i64,
    pub qty: i64,
    /// The price the cashier saw. Must still match the product's price.
    pub unit_price: i64,
    pub line_discount: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentInput {
    pub method: String,
    /// Cents. For cash, what the customer handed over.
    pub amount: i64,
    pub reference: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaleInput {
    /// Set by `complete_sale` from the logged-in user; anything the UI sends is ignored.
    #[serde(skip)]
    pub user_id: i64,
    /// Set by `complete_sale` to the open shift.
    #[serde(skip)]
    pub shift_id: i64,
    pub lines: Vec<SaleLineInput>,
    pub bill_discount: i64,
    pub payments: Vec<PaymentInput>,
    /// The customer's account. Required when any of the bill is on credit.
    #[serde(default)]
    pub customer_id: Option<i64>,
    /// The total the cashier saw and the customer is paying.
    pub expected_total: i64,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaleResult {
    pub sale_id: i64,
    pub invoice_no: String,
    pub grand_total: i64,
    pub change: i64,
}

// ---------- Pure rules (mirror src/lib/cart.ts) ----------

/// Basis points of an amount, rounded half up. Same as `percentOf` in cart.ts.
pub(crate) fn percent_of(cents: i64, basis_points: i64) -> i64 {
    (cents * basis_points + 5000).div_euclid(10000)
}

#[derive(Debug, PartialEq)]
pub(crate) struct Totals {
    pub subtotal: i64,
    pub bill_discount: i64,
    pub tax_total: i64,
    pub grand_total: i64,
}

/// Same as `cartTotals` in cart.ts. `lines` are (unit price, qty, line discount).
pub(crate) fn totals(lines: &[(i64, i64, i64)], bill_discount: i64, tax_rate_bp: i64) -> Totals {
    let subtotal: i64 = lines.iter().map(|&(price, qty, discount)| price * qty - discount).sum();
    let bill_discount = bill_discount.min(subtotal);
    let tax_total = percent_of(subtotal - bill_discount, tax_rate_bp);
    Totals {
        subtotal,
        bill_discount,
        tax_total,
        grand_total: subtotal - bill_discount + tax_total,
    }
}

/// Checks the payments cover the bill and returns the change. Only cash gives
/// change; card and credit (put on the customer's account) cannot add up to
/// more than the bill.
pub(crate) fn settle(grand_total: i64, payments: &[PaymentInput]) -> Result<i64, String> {
    let mut cash = 0;
    let mut other = 0;
    for p in payments {
        if p.amount <= 0 {
            return Err("Every payment must be more than zero.".into());
        }
        match p.method.as_str() {
            "cash" => cash += p.amount,
            "card" | "credit" => other += p.amount,
            m => return Err(format!("Unknown payment method: {m}")),
        }
    }
    if other > grand_total {
        return Err("Card and credit payments cannot be more than the bill.".into());
    }
    let paid = cash + other;
    if paid < grand_total {
        return Err("The payments do not cover the bill.".into());
    }
    Ok(paid - grand_total)
}

/// INV-YYYYMMDD-0001, numbered from 1 each day. `last` is the day's highest number so far.
pub(crate) fn next_invoice_no(date_yyyymmdd: &str, last: Option<&str>) -> String {
    let seq = last
        .and_then(|no| no.rsplit('-').next())
        .and_then(|n| n.parse::<u32>().ok())
        .unwrap_or(0)
        + 1;
    format!("INV-{date_yyyymmdd}-{seq:04}")
}

// ---------- Saving ----------

/// Saves a sale for the logged-in user in the open shift.
#[tauri::command]
pub async fn complete_sale(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    mut sale: SaleInput,
) -> Result<SaleResult, String> {
    let user = session.require_user()?;
    let pool = pool(&db).await?;
    let mut conn = pool.acquire().await.map_err(db_error)?;
    sale.user_id = user.id;
    sale.shift_id = open_shift_id(&mut conn).await?.ok_or(NO_SHIFT)?;
    drop(conn);
    save_sale(&pool, sale).await
}

const NO_SHIFT: &str = "No shift is open. Open a shift before selling.";

pub(crate) async fn save_sale(pool: &Pool<Sqlite>, sale: SaleInput) -> Result<SaleResult, String> {
    if sale.lines.is_empty() {
        return Err("The bill is empty.".into());
    }
    if sale.bill_discount < 0 {
        return Err("A discount cannot be negative.".into());
    }

    let mut tx = pool.begin().await.map_err(db_error)?;
    let result = save_in(&mut tx, &sale).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(result)
}

struct CheckedLine {
    product_id: i64,
    name: String,
    unit_price: i64,
    /// Snapshot of the cost price, for profit reports.
    unit_cost: i64,
    qty: i64,
    line_discount: i64,
}

async fn save_in(conn: &mut SqliteConnection, sale: &SaleInput) -> Result<SaleResult, String> {
    let user_active: Option<i64> = sqlx::query_scalar("SELECT is_active FROM users WHERE id = ?")
        .bind(sale.user_id)
        .fetch_optional(&mut *conn)
        .await
        .map_err(db_error)?;
    if user_active != Some(1) {
        return Err("The signed-in user cannot make sales.".into());
    }
    // The shift may have been closed since the bill was started.
    if open_shift_id(&mut *conn).await? != Some(sale.shift_id) {
        return Err(NO_SHIFT.into());
    }

    // Check every line against the product as it is now.
    let mut lines = Vec::with_capacity(sale.lines.len());
    for line in &sale.lines {
        if line.qty <= 0 {
            return Err("Quantities must be 1 or more.".into());
        }
        let product: Option<(String, i64, i64, i64)> =
            sqlx::query_as("SELECT name, sell_price, is_active, cost_price FROM products WHERE id = ?")
                .bind(line.product_id)
                .fetch_optional(&mut *conn)
                .await
                .map_err(db_error)?;
        let (name, price, active, cost) = product.ok_or("A product on the bill no longer exists.")?;
        if active != 1 {
            return Err(format!("{name} is no longer sold. Remove it from the bill."));
        }
        if price != line.unit_price {
            return Err(format!("The price of {name} has changed. Remove it from the bill and add it again."));
        }
        if line.line_discount < 0 || line.line_discount > price * line.qty {
            return Err(format!("The discount on {name} is not valid."));
        }
        lines.push(CheckedLine {
            product_id: line.product_id,
            name,
            unit_price: price,
            unit_cost: cost,
            qty: line.qty,
            line_discount: line.line_discount,
        });
    }

    let tax_rate_bp: i64 = sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = 'tax_rate_bp'")
        .fetch_optional(&mut *conn)
        .await
        .map_err(db_error)?
        .and_then(|v| v.trim().parse().ok())
        .filter(|&v| v >= 0)
        .unwrap_or(0);

    let amounts: Vec<(i64, i64, i64)> = lines.iter().map(|l| (l.unit_price, l.qty, l.line_discount)).collect();
    let t = totals(&amounts, sale.bill_discount, tax_rate_bp);
    if t.grand_total != sale.expected_total {
        return Err("The bill total has changed (prices or tax). Check the bill and try again.".into());
    }
    let change = settle(t.grand_total, &sale.payments)?;

    if let Some(customer_id) = sale.customer_id {
        let active: Option<i64> = sqlx::query_scalar("SELECT is_active FROM customers WHERE id = ?")
            .bind(customer_id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(db_error)?;
        if active != Some(1) {
            return Err("That customer account is closed or does not exist.".into());
        }
    } else if sale.payments.iter().any(|p| p.method == "credit") {
        return Err("Choose the customer whose account the credit goes on.".into());
    }

    // Invoice number: the next one for today, in local time.
    let today: String = sqlx::query_scalar("SELECT strftime('%Y%m%d', 'now', 'localtime')")
        .fetch_one(&mut *conn)
        .await
        .map_err(db_error)?;
    let last: Option<String> = sqlx::query_scalar(
        "SELECT invoice_no FROM sales WHERE invoice_no LIKE ? ORDER BY length(invoice_no) DESC, invoice_no DESC LIMIT 1",
    )
    .bind(format!("INV-{today}-%"))
    .fetch_optional(&mut *conn)
    .await
    .map_err(db_error)?;
    let invoice_no = next_invoice_no(&today, last.as_deref());

    let sale_id = sqlx::query(
        "INSERT INTO sales (invoice_no, user_id, shift_id, customer_id, subtotal, discount_total, tax_total, grand_total, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed')",
    )
    .bind(&invoice_no)
    .bind(sale.user_id)
    .bind(sale.shift_id)
    .bind(sale.customer_id)
    .bind(t.subtotal)
    .bind(t.bill_discount)
    .bind(t.tax_total)
    .bind(t.grand_total)
    .execute(&mut *conn)
    .await
    .map_err(db_error)?
    .last_insert_rowid();

    for l in &lines {
        sqlx::query(
            "INSERT INTO sale_items (sale_id, product_id, product_name, unit_price, unit_cost, qty, line_discount, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(sale_id)
        .bind(l.product_id)
        .bind(&l.name)
        .bind(l.unit_price)
        .bind(l.unit_cost)
        .bind(l.qty)
        .bind(l.line_discount)
        .bind(l.unit_price * l.qty - l.line_discount)
        .execute(&mut *conn)
        .await
        .map_err(db_error)?;

        sqlx::query(
            "UPDATE products SET stock_qty = stock_qty - ?, updated_at = datetime('now', 'localtime') WHERE id = ?",
        )
        .bind(l.qty)
        .bind(l.product_id)
        .execute(&mut *conn)
        .await
        .map_err(db_error)?;

        sqlx::query(
            "INSERT INTO stock_movements (product_id, change_qty, reason, ref_sale_id, user_id)
             VALUES (?, ?, 'sale', ?, ?)",
        )
        .bind(l.product_id)
        .bind(-l.qty)
        .bind(sale_id)
        .bind(sale.user_id)
        .execute(&mut *conn)
        .await
        .map_err(db_error)?;
    }

    // Change is recorded on the last cash payment.
    let last_cash = sale.payments.iter().rposition(|p| p.method == "cash");
    for (i, p) in sale.payments.iter().enumerate() {
        let reference = p.reference.as_deref().map(str::trim).filter(|r| !r.is_empty());
        sqlx::query("INSERT INTO payments (sale_id, method, amount, change_given, reference) VALUES (?, ?, ?, ?, ?)")
            .bind(sale_id)
            .bind(&p.method)
            .bind(p.amount)
            .bind(if Some(i) == last_cash { change } else { 0 })
            .bind(reference)
            .execute(&mut *conn)
            .await
            .map_err(db_error)?;
    }

    Ok(SaleResult {
        sale_id,
        invoice_no,
        grand_total: t.grand_total,
        change,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_db_with_shift;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    fn cash(amount: i64) -> PaymentInput {
        PaymentInput { method: "cash".into(), amount, reference: None }
    }

    fn card(amount: i64, reference: &str) -> PaymentInput {
        PaymentInput { method: "card".into(), amount, reference: Some(reference.into()) }
    }

    #[test]
    fn totals_match_cart_ts() {
        // Same cases as cart.test.ts.
        assert_eq!(
            totals(&[(12000, 2, 4000), (125050, 1, 0)], 5050, 0),
            Totals { subtotal: 145050, bill_discount: 5050, tax_total: 0, grand_total: 140000 }
        );
        assert_eq!(totals(&[(12000, 1, 0)], 99999, 0).grand_total, 0);
        assert_eq!(
            totals(&[(12000, 1, 0)], 2000, 1800),
            Totals { subtotal: 12000, bill_discount: 2000, tax_total: 1800, grand_total: 11800 }
        );
        assert_eq!(totals(&[(999, 1, 0)], 0, 1800).tax_total, 180);
        assert_eq!(percent_of(1255, 1000), 126);
        assert_eq!(percent_of(1254, 1000), 125);
    }

    #[test]
    fn settle_rules() {
        assert_eq!(settle(8750, &[cash(10000)]), Ok(1250));
        assert_eq!(settle(8750, &[card(8750, "1")]), Ok(0));
        assert_eq!(settle(10000, &[card(6000, "1"), cash(5000)]), Ok(1000));
        assert_eq!(settle(0, &[]), Ok(0));
        assert!(settle(10000, &[cash(9999)]).is_err());
        assert!(settle(10000, &[card(10001, "1")]).is_err());
        assert!(settle(10000, &[card(10000, "1"), cash(0)]).is_err());
        assert!(settle(100, &[PaymentInput { method: "cheque".into(), amount: 100, reference: None }]).is_err());
    }

    #[test]
    fn invoice_numbers() {
        assert_eq!(next_invoice_no("20261218", None), "INV-20261218-0001");
        assert_eq!(next_invoice_no("20261218", Some("INV-20261218-0041")), "INV-20261218-0042");
        assert_eq!(next_invoice_no("20261218", Some("INV-20261218-9999")), "INV-20261218-10000");
    }

    async fn add_product(db: &Pool<Sqlite>, name: &str, price: i64, stock: i64) -> i64 {
        sqlx::query("INSERT INTO products (name, sell_price, stock_qty) VALUES (?, ?, ?)")
            .bind(name)
            .bind(price)
            .bind(stock)
            .execute(db)
            .await
            .unwrap()
            .last_insert_rowid()
    }

    fn line(product_id: i64, price: i64, qty: i64, discount: i64) -> SaleLineInput {
        SaleLineInput { product_id, qty, unit_price: price, line_discount: discount }
    }

    fn sale(lines: Vec<SaleLineInput>, bill_discount: i64, payments: Vec<PaymentInput>, expected_total: i64) -> SaleInput {
        // User 1 is the placeholder owner from migration 002.
        SaleInput { user_id: 1, shift_id: 1, lines, bill_discount, payments, customer_id: None, expected_total }
    }

    async fn count(db: &Pool<Sqlite>, table: &str) -> i64 {
        // Test-only; `table` is always a literal.
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}"))).fetch_one(db).await.unwrap()
    }

    async fn stock(db: &Pool<Sqlite>, id: i64) -> i64 {
        sqlx::query_scalar("SELECT stock_qty FROM products WHERE id = ?").bind(id).fetch_one(db).await.unwrap()
    }

    #[test]
    fn a_sale_saves_everything_together() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = add_product(&db, "Soap", 12000, 10).await;
            let milk = add_product(&db, "Milk", 125050, 3).await;

            let result = save_sale(
                &db,
                sale(
                    vec![line(soap, 12000, 2, 4000), line(milk, 125050, 1, 0)],
                    5050,
                    vec![card(100000, " 7781 "), cash(50000)],
                    140000,
                ),
            )
            .await
            .unwrap();

            assert!(result.invoice_no.starts_with("INV-") && result.invoice_no.ends_with("-0001"), "{}", result.invoice_no);
            assert_eq!((result.grand_total, result.change), (140000, 10000));

            let row: (i64, i64, i64, i64, String) =
                sqlx::query_as("SELECT subtotal, discount_total, tax_total, grand_total, status FROM sales WHERE id = ?")
                    .bind(result.sale_id)
                    .fetch_one(&db)
                    .await
                    .unwrap();
            assert_eq!(row, (145050, 5050, 0, 140000, "completed".into()));

            let items: Vec<(String, i64, i64, i64, i64)> = sqlx::query_as(
                "SELECT product_name, unit_price, qty, line_discount, line_total FROM sale_items ORDER BY id",
            )
            .fetch_all(&db)
            .await
            .unwrap();
            assert_eq!(items, vec![("Soap".into(), 12000, 2, 4000, 20000), ("Milk".into(), 125050, 1, 0, 125050)]);

            let payments: Vec<(String, i64, i64, Option<String>)> =
                sqlx::query_as("SELECT method, amount, change_given, reference FROM payments ORDER BY id")
                    .fetch_all(&db)
                    .await
                    .unwrap();
            assert_eq!(
                payments,
                vec![("card".into(), 100000, 0, Some("7781".into())), ("cash".into(), 50000, 10000, None)]
            );

            assert_eq!((stock(&db, soap).await, stock(&db, milk).await), (8, 2));
            let moves: Vec<(i64, i64, String, i64)> =
                sqlx::query_as("SELECT product_id, change_qty, reason, ref_sale_id FROM stock_movements ORDER BY id")
                    .fetch_all(&db)
                    .await
                    .unwrap();
            assert_eq!(moves, vec![(soap, -2, "sale".into(), result.sale_id), (milk, -1, "sale".into(), result.sale_id)]);
        });
    }

    #[test]
    fn invoice_numbers_count_up_within_a_day() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = add_product(&db, "Soap", 100, 100).await;
            let mut numbers = Vec::new();
            for _ in 0..3 {
                let r = save_sale(&db, sale(vec![line(soap, 100, 1, 0)], 0, vec![cash(100)], 100)).await.unwrap();
                numbers.push(r.invoice_no);
            }
            assert!(numbers[0].ends_with("-0001") && numbers[1].ends_with("-0002") && numbers[2].ends_with("-0003"));
        });
    }

    #[test]
    fn stock_may_go_negative_on_a_sale() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = add_product(&db, "Soap", 100, 1).await;
            save_sale(&db, sale(vec![line(soap, 100, 3, 0)], 0, vec![cash(300)], 300)).await.unwrap();
            assert_eq!(stock(&db, soap).await, -2);
        });
    }

    #[test]
    fn tax_from_settings_is_checked() {
        run(async {
            let db = test_db_with_shift().await;
            sqlx::query("UPDATE settings SET value = '1800' WHERE key = 'tax_rate_bp'").execute(&db).await.unwrap();
            let soap = add_product(&db, "Soap", 10000, 5).await;
            // Without tax the page would show 10000; with 18% it is 11800.
            assert!(save_sale(&db, sale(vec![line(soap, 10000, 1, 0)], 0, vec![cash(10000)], 10000)).await.is_err());
            let r = save_sale(&db, sale(vec![line(soap, 10000, 1, 0)], 0, vec![cash(11800)], 11800)).await.unwrap();
            assert_eq!(r.grand_total, 11800);
        });
    }

    async fn assert_nothing_saved(db: &Pool<Sqlite>, product: i64, stock_before: i64) {
        assert_eq!(count(db, "sales").await, 0);
        assert_eq!(count(db, "sale_items").await, 0);
        assert_eq!(count(db, "payments").await, 0);
        assert_eq!(count(db, "stock_movements").await, 0);
        assert_eq!(stock(db, product).await, stock_before);
    }

    #[test]
    fn refused_sales_save_nothing() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = add_product(&db, "Soap", 12000, 10).await;
            let gone = add_product(&db, "Old", 500, 10).await;
            sqlx::query("UPDATE products SET is_active = 0 WHERE id = ?").bind(gone).execute(&db).await.unwrap();

            let cases = vec![
                ("empty bill", sale(vec![], 0, vec![], 0)),
                ("price changed", sale(vec![line(soap, 11000, 1, 0)], 0, vec![cash(11000)], 11000)),
                ("total mismatch", sale(vec![line(soap, 12000, 1, 0)], 0, vec![cash(12000)], 11999)),
                ("underpaid", sale(vec![line(soap, 12000, 1, 0)], 0, vec![cash(11999)], 12000)),
                ("card over total", sale(vec![line(soap, 12000, 1, 0)], 0, vec![card(13000, "1")], 12000)),
                ("zero qty", sale(vec![line(soap, 12000, 0, 0)], 0, vec![cash(1)], 0)),
                ("discount too big", sale(vec![line(soap, 12000, 1, 12001)], 0, vec![], 0)),
                ("negative bill discount", sale(vec![line(soap, 12000, 1, 0)], -1, vec![cash(12001)], 12001)),
                ("inactive product", sale(vec![line(gone, 500, 1, 0)], 0, vec![cash(500)], 500)),
                ("missing product", sale(vec![line(999, 500, 1, 0)], 0, vec![cash(500)], 500)),
            ];
            for (what, s) in cases {
                assert!(save_sale(&db, s).await.is_err(), "{what} should be refused");
            }
            let mut bad_user = sale(vec![line(soap, 12000, 1, 0)], 0, vec![cash(12000)], 12000);
            bad_user.user_id = 42;
            assert!(save_sale(&db, bad_user).await.is_err());
            let mut wrong_shift = sale(vec![line(soap, 12000, 1, 0)], 0, vec![cash(12000)], 12000);
            wrong_shift.shift_id = 2;
            assert!(save_sale(&db, wrong_shift).await.is_err());
            sqlx::query("UPDATE shifts SET closed_at = datetime('now') WHERE id = 1").execute(&db).await.unwrap();
            let after_close = sale(vec![line(soap, 12000, 1, 0)], 0, vec![cash(12000)], 12000);
            assert_eq!(save_sale(&db, after_close).await.unwrap_err(), NO_SHIFT);

            assert_nothing_saved(&db, soap, 10).await;
        });
    }

    #[test]
    fn a_failure_part_way_rolls_back() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = add_product(&db, "Soap", 100, 10).await;
            // Make the last step (payments) fail, after the sale, items and stock were written.
            sqlx::raw_sql(
                "CREATE TRIGGER fail_payments BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )
            .execute(&db)
            .await
            .unwrap();
            let err = save_sale(&db, sale(vec![line(soap, 100, 2, 0)], 0, vec![cash(200)], 200)).await.unwrap_err();
            assert!(err.contains("disk full"), "{err}");
            assert_nothing_saved(&db, soap, 10).await;
        });
    }

    #[test]
    fn a_fifty_item_sale() {
        run(async {
            let db = test_db_with_shift().await;
            let mut lines = Vec::new();
            let mut total = 0;
            for i in 1..=50 {
                let price = 1000 + i;
                let id = add_product(&db, &format!("Item {i}"), price, 100).await;
                lines.push(line(id, price, 2, 0));
                total += price * 2;
            }
            let started = std::time::Instant::now();
            let r = save_sale(&db, sale(lines, 0, vec![cash(total)], total)).await.unwrap();
            assert!(started.elapsed().as_millis() < 2000);
            assert_eq!(r.grand_total, total);
            assert_eq!(count(&db, "sale_items").await, 50);
            assert_eq!(count(&db, "stock_movements").await, 50);
        });
    }
}
