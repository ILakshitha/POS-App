//! Voids and refunds. Both are admin only, and each runs in ONE transaction
//! with the stock it returns.
//!
//! - A void cancels a sale from the open shift as if it never happened: every
//!   item goes back into stock and the sale drops out of the shift's figures.
//!   Older sales are refunded instead, so closed shifts never change.
//! - A refund gives money back for some or all items, from the open shift's
//!   drawer (cash) or to the card. Each item's share is its part of what the
//!   customer actually paid, after discounts and with tax.

use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite, SqliteConnection};
use tauri::State;
use tauri_plugin_sql::DbInstances;

use crate::auth::{Session, SessionUser};
use crate::db::{db_error, pool};
use crate::shift::open_shift_id;

// ---------- Pure rules (mirror src/lib/refund.ts) ----------

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct RefundLine {
    /// unit price x qty - line discount, cents.
    pub line_total: i64,
    pub qty: i64,
    /// Units already refunded.
    pub refunded_qty: i64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct SaleMoney {
    pub subtotal: i64,
    pub tax_total: i64,
    pub grand_total: i64,
    /// Sum of earlier refunds, and their tax.
    pub refunded: i64,
    pub refunded_tax: i64,
}

#[derive(Debug, PartialEq)]
pub(crate) struct RefundSplit {
    /// Per line, in the same order as the lines. Zero where nothing is refunded.
    pub amounts: Vec<i64>,
    pub total: i64,
    pub tax: i64,
    /// True when this refund covers every unit still unrefunded.
    pub completes_sale: bool,
}

/// a * b / c rounded half up, for non-negative values, without overflow.
fn mul_div_round(a: i64, b: i64, c: i64) -> i64 {
    let (a, b, c) = (a as i128, b as i128, c as i128);
    ((2 * a * b + c) / (2 * c)) as i64
}

/// What to give back for `qty[i]` more units of each line.
///
/// A unit's share is its line total spread over the line's units, scaled from
/// the subtotal to the grand total (so the bill discount and tax are shared out
/// too). The refund that empties the sale gives back exactly what is left,
/// so the refunds always add up to the grand total.
pub(crate) fn split_refund(sale: SaleMoney, lines: &[RefundLine], qty: &[i64]) -> Result<RefundSplit, String> {
    if qty.len() != lines.len() {
        return Err("The refund does not match the sale's items.".into());
    }
    for (line, &k) in lines.iter().zip(qty) {
        if k < 0 || k > line.qty - line.refunded_qty {
            return Err("You cannot refund more than was sold.".into());
        }
    }
    if qty.iter().all(|&k| k == 0) {
        return Err("Choose at least one item to refund.".into());
    }

    let mut amounts: Vec<i64> = lines
        .iter()
        .zip(qty)
        .map(|(line, &k)| {
            if k == 0 || sale.subtotal <= 0 {
                0
            } else {
                mul_div_round(line.line_total * k, sale.grand_total, line.qty * sale.subtotal)
            }
        })
        .collect();

    let remaining = sale.grand_total - sale.refunded;
    let completes_sale = lines.iter().zip(qty).all(|(line, &k)| line.refunded_qty + k == line.qty);
    let sum: i64 = amounts.iter().sum();
    let total = if completes_sale { remaining } else { sum.min(remaining) };
    // Put any rounding difference on the last refunded line.
    if let Some(last) = qty.iter().rposition(|&k| k > 0) {
        amounts[last] += total - sum;
    }

    let tax_left = sale.tax_total - sale.refunded_tax;
    let tax = if completes_sale {
        tax_left
    } else if sale.grand_total > 0 {
        mul_div_round(total, sale.tax_total, sale.grand_total).min(tax_left)
    } else {
        0
    };

    Ok(RefundSplit { amounts, total, tax, completes_sale })
}

// ---------- Void ----------

#[tauri::command]
pub async fn void_sale(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    sale_id: i64,
    reason: String,
) -> Result<(), String> {
    let user = session.require_admin()?;
    void(&pool(&db).await?, &user, sale_id, &reason).await
}

pub(crate) async fn void(pool: &Pool<Sqlite>, user: &SessionUser, sale_id: i64, reason: &str) -> Result<(), String> {
    let reason = reason.trim();
    if reason.is_empty() {
        return Err("Enter a reason for the void.".into());
    }
    let mut tx = pool.begin().await.map_err(db_error)?;
    let sale: Option<(String, Option<i64>, String)> =
        sqlx::query_as("SELECT status, shift_id, invoice_no FROM sales WHERE id = ?")
            .bind(sale_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?;
    let (status, shift_id, invoice_no) = sale.ok_or("That sale does not exist.")?;
    if status != "completed" {
        return Err(format!("This sale is already {status}."));
    }
    let open = open_shift_id(&mut tx).await?;
    if open.is_none() || shift_id != open {
        return Err("Only sales from the open shift can be voided. Refund older sales instead.".into());
    }
    let refunds: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM refunds WHERE sale_id = ?")
        .bind(sale_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
    if refunds > 0 {
        return Err("This sale has refunds, so it cannot be voided. Refund the rest instead.".into());
    }

    sqlx::query(
        "UPDATE sales SET status = 'voided', voided_at = datetime('now', 'localtime'), voided_by = ?, void_reason = ?
         WHERE id = ?",
    )
    .bind(user.id)
    .bind(reason)
    .bind(sale_id)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?;

    let items: Vec<(i64, i64)> = sqlx::query_as("SELECT product_id, qty FROM sale_items WHERE sale_id = ?")
        .bind(sale_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
    let note = format!("Void {invoice_no}");
    for (product_id, qty) in items {
        return_stock(&mut tx, product_id, qty, "void", sale_id, user.id, &note).await?;
    }
    tx.commit().await.map_err(db_error)
}

/// Puts units back into stock and logs the movement.
async fn return_stock(
    conn: &mut SqliteConnection,
    product_id: i64,
    qty: i64,
    reason: &str,
    sale_id: i64,
    user_id: i64,
    note: &str,
) -> Result<(), String> {
    sqlx::query("UPDATE products SET stock_qty = stock_qty + ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
        .bind(qty)
        .bind(product_id)
        .execute(&mut *conn)
        .await
        .map_err(db_error)?;
    sqlx::query(
        "INSERT INTO stock_movements (product_id, change_qty, reason, ref_sale_id, user_id, note) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(product_id)
    .bind(qty)
    .bind(reason)
    .bind(sale_id)
    .bind(user_id)
    .bind(note)
    .execute(&mut *conn)
    .await
    .map_err(db_error)?;
    Ok(())
}

// ---------- Refund ----------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefundItemInput {
    pub sale_item_id: i64,
    pub qty: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefundInput {
    pub sale_id: i64,
    pub items: Vec<RefundItemInput>,
    /// "cash" (from the drawer), "card", or "credit" (taken off the customer's
    /// account; only for sales paid partly or wholly on credit).
    pub method: String,
    pub reason: String,
    /// The amount the admin saw. Must match what is worked out here.
    pub expected_amount: i64,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefundResult {
    pub refund_id: i64,
    pub amount: i64,
    pub sale_status: String,
}

#[tauri::command]
pub async fn refund_sale(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    refund: RefundInput,
) -> Result<RefundResult, String> {
    let user = session.require_admin()?;
    save_refund(&pool(&db).await?, &user, &refund).await
}

pub(crate) async fn save_refund(pool: &Pool<Sqlite>, user: &SessionUser, input: &RefundInput) -> Result<RefundResult, String> {
    if !matches!(input.method.as_str(), "cash" | "card" | "credit") {
        return Err(format!("Unknown refund method: {}", input.method));
    }
    let reason = input.reason.trim();
    if reason.is_empty() {
        return Err("Enter a reason for the refund.".into());
    }

    let mut tx = pool.begin().await.map_err(db_error)?;
    let shift_id = open_shift_id(&mut tx).await?.ok_or("Open a shift before giving a refund.")?;

    let sale: Option<(String, String, i64, i64, i64)> =
        sqlx::query_as("SELECT status, invoice_no, subtotal, tax_total, grand_total FROM sales WHERE id = ?")
            .bind(input.sale_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?;
    let (status, invoice_no, subtotal, tax_total, grand_total) = sale.ok_or("That sale does not exist.")?;
    if status != "completed" {
        return Err(format!("This sale is {status}: nothing more can be refunded."));
    }
    let (refunded, refunded_tax): (i64, i64) =
        sqlx::query_as("SELECT COALESCE(SUM(amount), 0), COALESCE(SUM(tax_amount), 0) FROM refunds WHERE sale_id = ?")
            .bind(input.sale_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;

    // (sale item id, product id, line total, qty, refunded qty), in a fixed order.
    let items: Vec<(i64, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT si.id, si.product_id, si.line_total, si.qty,
                COALESCE((SELECT SUM(ri.qty) FROM refund_items ri WHERE ri.sale_item_id = si.id), 0)
         FROM sale_items si WHERE si.sale_id = ? ORDER BY si.id",
    )
    .bind(input.sale_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_error)?;

    let mut qty = vec![0; items.len()];
    for req in &input.items {
        let index = items
            .iter()
            .position(|it| it.0 == req.sale_item_id)
            .ok_or("An item in the refund is not on this sale.")?;
        qty[index] += req.qty;
    }
    let lines: Vec<RefundLine> = items
        .iter()
        .map(|&(_, _, line_total, qty, refunded_qty)| RefundLine { line_total, qty, refunded_qty })
        .collect();
    let money = SaleMoney { subtotal, tax_total, grand_total, refunded, refunded_tax };
    let split = split_refund(money, &lines, &qty)?;
    if split.total != input.expected_amount {
        return Err("The refund amount has changed. Close the refund and try again.".into());
    }
    if input.method == "credit" {
        // Only what is still owed on this sale can come off the account.
        let (on_credit, credited_back): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE sale_id = ?1 AND method = 'credit'),
                    (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE sale_id = ?1 AND method = 'credit')",
        )
        .bind(input.sale_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_error)?;
        if on_credit == 0 {
            return Err("This sale was not on credit. Refund it in cash or by card.".into());
        }
        if split.total > on_credit - credited_back {
            return Err(format!(
                "At most {} of this sale can come off the account. Refund the rest in cash or by card.",
                crate::money::format_amount(on_credit - credited_back)
            ));
        }
    }

    let refund_id = sqlx::query(
        "INSERT INTO refunds (sale_id, user_id, shift_id, method, amount, tax_amount, reason) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(input.sale_id)
    .bind(user.id)
    .bind(shift_id)
    .bind(&input.method)
    .bind(split.total)
    .bind(split.tax)
    .bind(reason)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?
    .last_insert_rowid();

    let note = format!("Refund {invoice_no}");
    for (i, &(sale_item_id, product_id, ..)) in items.iter().enumerate() {
        if qty[i] == 0 {
            continue;
        }
        sqlx::query("INSERT INTO refund_items (refund_id, sale_item_id, qty, amount) VALUES (?, ?, ?, ?)")
            .bind(refund_id)
            .bind(sale_item_id)
            .bind(qty[i])
            .bind(split.amounts[i])
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        return_stock(&mut tx, product_id, qty[i], "return", input.sale_id, user.id, &note).await?;
    }

    let sale_status = if split.completes_sale { "refunded" } else { "completed" };
    if split.completes_sale {
        sqlx::query("UPDATE sales SET status = 'refunded' WHERE id = ?")
            .bind(input.sale_id)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
    }
    tx.commit().await.map_err(db_error)?;
    Ok(RefundResult { refund_id, amount: split.total, sale_status: sale_status.into() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sales::{PaymentInput, SaleInput, SaleLineInput, save_sale};
    use crate::test_db_with_shift;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    fn line(line_total: i64, qty: i64, refunded_qty: i64) -> RefundLine {
        RefundLine { line_total, qty, refunded_qty }
    }

    fn money(subtotal: i64, tax_total: i64, grand_total: i64) -> SaleMoney {
        SaleMoney { subtotal, tax_total, grand_total, refunded: 0, refunded_tax: 0 }
    }

    #[test]
    fn refunds_a_share_of_what_was_paid() {
        // 3 x 100 and 1 x 200, no discount or tax.
        let lines = [line(30000, 3, 0), line(20000, 1, 0)];
        let split = split_refund(money(50000, 0, 50000), &lines, &[1, 0]).unwrap();
        assert_eq!(split, RefundSplit { amounts: vec![10000, 0], total: 10000, tax: 0, completes_sale: false });

        // A 10% bill discount is shared out: 1 of 3 units of 300 out of 500 -> 100 * 0.9.
        let split = split_refund(money(50000, 0, 45000), &lines, &[1, 0]).unwrap();
        assert_eq!(split.total, 9000);

        // Tax on top: 18% of 450 = 81 -> grand 531.
        let split = split_refund(money(50000, 8100, 53100), &lines, &[0, 1]).unwrap();
        assert_eq!(split.total, 21240); // 200 * 531 / 500
        assert_eq!(split.tax, 3240); // 21240 * 81 / 531
    }

    #[test]
    fn the_last_refund_gives_back_exactly_what_is_left() {
        // Three units of 1.00 with a 0.01 bill discount: shares round, the last refund absorbs it.
        let total = 299;
        let lines = [line(300, 3, 0)];
        let first = split_refund(money(300, 0, total), &lines, &[1]).unwrap();
        assert_eq!(first.total, 100); // 99.67 rounds to 100
        let after_one = SaleMoney { refunded: first.total, ..money(300, 0, total) };
        let second = split_refund(after_one, &[line(300, 3, 1)], &[1]).unwrap();
        let after_two = SaleMoney { refunded: first.total + second.total, ..money(300, 0, total) };
        let last = split_refund(after_two, &[line(300, 3, 2)], &[1]).unwrap();
        assert!(last.completes_sale);
        assert_eq!(first.total + second.total + last.total, total);

        // Refunding everything at once returns the grand total and all the tax.
        let all = split_refund(money(50000, 8100, 53100), &[line(30000, 3, 0), line(20000, 1, 0)], &[3, 1]).unwrap();
        assert_eq!((all.total, all.tax, all.completes_sale), (53100, 8100, true));
        assert_eq!(all.amounts.iter().sum::<i64>(), 53100);
    }

    #[test]
    fn refund_rules() {
        let lines = [line(30000, 3, 1), line(20000, 1, 0)];
        assert!(split_refund(money(50000, 0, 50000), &lines, &[3, 0]).is_err()); // only 2 left
        assert!(split_refund(money(50000, 0, 50000), &lines, &[0, 0]).is_err());
        assert!(split_refund(money(50000, 0, 50000), &lines, &[-1, 1]).is_err());
        assert!(split_refund(money(50000, 0, 50000), &lines, &[1]).is_err());
        // A free sale refunds nothing but still returns the stock.
        let free = split_refund(money(0, 0, 0), &[line(0, 2, 0)], &[2]).unwrap();
        assert_eq!((free.total, free.completes_sale), (0, true));
    }

    #[test]
    fn big_amounts_do_not_overflow() {
        let split = split_refund(money(9_000_000_000, 0, 9_000_000_000), &[line(9_000_000_000, 9999, 0)], &[9998]).unwrap();
        assert_eq!(split.total, 8_999_099_910);
    }

    fn admin() -> SessionUser {
        SessionUser { id: 1, name: "Owner".into(), role: "admin".into() }
    }

    async fn product(db: &Pool<Sqlite>, price: i64, stock: i64) -> i64 {
        sqlx::query("INSERT INTO products (name, cost_price, sell_price, stock_qty) VALUES ('Soap', 80, ?, ?)")
            .bind(price)
            .bind(stock)
            .execute(db)
            .await
            .unwrap()
            .last_insert_rowid()
    }

    async fn sell(db: &Pool<Sqlite>, lines: Vec<(i64, i64, i64)>, total: i64) -> i64 {
        let sale = SaleInput {
            user_id: 1,
            shift_id: 1,
            lines: lines
                .into_iter()
                .map(|(product_id, qty, unit_price)| SaleLineInput { product_id, qty, unit_price, line_discount: 0 })
                .collect(),
            bill_discount: 0,
            payments: vec![PaymentInput { method: "cash".into(), amount: total, reference: None }],
            customer_id: None,
            expected_total: total,
        };
        save_sale(db, sale).await.unwrap().sale_id
    }

    async fn stock(db: &Pool<Sqlite>, id: i64) -> i64 {
        sqlx::query_scalar("SELECT stock_qty FROM products WHERE id = ?").bind(id).fetch_one(db).await.unwrap()
    }

    async fn item_ids(db: &Pool<Sqlite>, sale_id: i64) -> Vec<i64> {
        sqlx::query_scalar("SELECT id FROM sale_items WHERE sale_id = ? ORDER BY id").bind(sale_id).fetch_all(db).await.unwrap()
    }

    #[test]
    fn void_returns_stock_and_marks_the_sale() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = product(&db, 100, 10).await;
            let sale = sell(&db, vec![(soap, 3, 100)], 300).await;
            assert_eq!(stock(&db, soap).await, 7);

            assert!(void(&db, &admin(), sale, "  ").await.is_err());
            void(&db, &admin(), sale, "Rang up twice").await.unwrap();
            assert_eq!(stock(&db, soap).await, 10);
            let (status, by, reason): (String, i64, String) =
                sqlx::query_as("SELECT status, voided_by, void_reason FROM sales WHERE id = ?")
                    .bind(sale).fetch_one(&db).await.unwrap();
            assert_eq!((status.as_str(), by, reason.as_str()), ("voided", 1, "Rang up twice"));
            let moves: Vec<(i64, String)> = sqlx::query_as(
                "SELECT change_qty, reason FROM stock_movements WHERE ref_sale_id = ? ORDER BY id",
            ).bind(sale).fetch_all(&db).await.unwrap();
            assert_eq!(moves, vec![(-3, "sale".into()), (3, "void".into())]);

            // Not twice.
            assert!(void(&db, &admin(), sale, "again").await.unwrap_err().contains("already voided"));
        });
    }

    #[test]
    fn void_only_in_the_open_shift_and_without_refunds() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = product(&db, 100, 10).await;
            let refunded = sell(&db, vec![(soap, 2, 100)], 200).await;
            let ids = item_ids(&db, refunded).await;
            let input = RefundInput {
                sale_id: refunded,
                items: vec![RefundItemInput { sale_item_id: ids[0], qty: 1 }],
                method: "cash".into(),
                reason: "Damaged".into(),
                expected_amount: 100,
            };
            save_refund(&db, &admin(), &input).await.unwrap();
            assert!(void(&db, &admin(), refunded, "x").await.unwrap_err().contains("has refunds"));

            let old = sell(&db, vec![(soap, 1, 100)], 100).await;
            sqlx::query("UPDATE shifts SET closed_at = datetime('now') WHERE id = 1").execute(&db).await.unwrap();
            sqlx::query("INSERT INTO shifts (user_id) VALUES (1)").execute(&db).await.unwrap();
            assert!(void(&db, &admin(), old, "x").await.unwrap_err().contains("open shift"));
            assert!(void(&db, &admin(), 999, "x").await.is_err());
        });
    }

    #[test]
    fn partial_then_full_refund() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = product(&db, 100, 10).await;
            let rice = product(&db, 250, 10).await;
            let sale = sell(&db, vec![(soap, 3, 100), (rice, 1, 250)], 550).await;
            let ids = item_ids(&db, sale).await;

            let mut input = RefundInput {
                sale_id: sale,
                items: vec![RefundItemInput { sale_item_id: ids[0], qty: 2 }],
                method: "cash".into(),
                reason: "Wrong size".into(),
                expected_amount: 999,
            };
            // The amount must match what the server works out.
            assert!(save_refund(&db, &admin(), &input).await.unwrap_err().contains("changed"));
            input.expected_amount = 200;
            let first = save_refund(&db, &admin(), &input).await.unwrap();
            assert_eq!((first.amount, first.sale_status.as_str()), (200, "completed"));
            assert_eq!(stock(&db, soap).await, 9);

            // Cannot refund the same units again.
            assert!(save_refund(&db, &admin(), &RefundInput { expected_amount: 100, ..input.clone() }).await.is_err());

            let rest = RefundInput {
                sale_id: sale,
                items: vec![
                    RefundItemInput { sale_item_id: ids[0], qty: 1 },
                    RefundItemInput { sale_item_id: ids[1], qty: 1 },
                ],
                method: "card".into(),
                reason: "Changed mind".into(),
                expected_amount: 350,
            };
            let second = save_refund(&db, &admin(), &rest).await.unwrap();
            assert_eq!(second.sale_status, "refunded");
            assert_eq!((stock(&db, soap).await, stock(&db, rice).await), (10, 10));

            let refunded: i64 = sqlx::query_scalar("SELECT SUM(amount) FROM refunds WHERE sale_id = ?")
                .bind(sale).fetch_one(&db).await.unwrap();
            assert_eq!(refunded, 550);
            let returns: i64 = sqlx::query_scalar(
                "SELECT SUM(change_qty) FROM stock_movements WHERE ref_sale_id = ? AND reason = 'return'",
            ).bind(sale).fetch_one(&db).await.unwrap();
            assert_eq!(returns, 4);
            // A fully refunded sale takes no more refunds.
            assert!(save_refund(&db, &admin(), &rest).await.is_err());
        });
    }

    #[test]
    fn refunds_need_an_open_shift_and_a_reason() {
        run(async {
            let db = test_db_with_shift().await;
            let soap = product(&db, 100, 10).await;
            let sale = sell(&db, vec![(soap, 1, 100)], 100).await;
            let ids = item_ids(&db, sale).await;
            let input = RefundInput {
                sale_id: sale,
                items: vec![RefundItemInput { sale_item_id: ids[0], qty: 1 }],
                method: "cash".into(),
                reason: " ".into(),
                expected_amount: 100,
            };
            assert!(save_refund(&db, &admin(), &input).await.unwrap_err().contains("reason"));
            let bad_method = RefundInput { method: "cheque".into(), reason: "x".into(), ..input.clone() };
            assert!(save_refund(&db, &admin(), &bad_method).await.is_err());
            let wrong_item = RefundInput {
                items: vec![RefundItemInput { sale_item_id: 999, qty: 1 }],
                reason: "x".into(),
                ..input.clone()
            };
            assert!(save_refund(&db, &admin(), &wrong_item).await.is_err());

            sqlx::query("UPDATE shifts SET closed_at = datetime('now')").execute(&db).await.unwrap();
            let ok = RefundInput { reason: "x".into(), ..input };
            assert!(save_refund(&db, &admin(), &ok).await.unwrap_err().contains("Open a shift"));
            // Nothing was saved by any of these.
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM refunds").fetch_one(&db).await.unwrap();
            assert_eq!(count, 0);
            assert_eq!(stock(&db, soap).await, 9);
        });
    }
}
