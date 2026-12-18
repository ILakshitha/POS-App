//! Shifts: the till is opened with a float of cash and closed by counting it.
//!
//! The shop has one till, so at most one shift is open at a time. Every sale
//! is recorded against the open shift; selling with no open shift is refused.
//! At close the cashier counts the cash without seeing the expected amount,
//! then the Z-report shows expected vs counted.

use serde::Serialize;
use sqlx::{Pool, Sqlite, SqliteConnection};
use tauri::State;
use tauri_plugin_sql::DbInstances;

use crate::auth::{Session, SessionUser};
use crate::db::{db_error, pool};

/// Everything on a Z-report. Amounts in cents.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShiftSummary {
    pub shift_id: i64,
    pub opened_by: String,
    pub opened_at: String,
    pub closed_by: Option<String>,
    pub closed_at: Option<String>,
    pub opening_cash: i64,
    /// Completed sales in this shift.
    pub sale_count: i64,
    pub void_count: i64,
    /// After line discounts, before the bill discount and tax.
    pub subtotal: i64,
    pub bill_discounts: i64,
    pub tax: i64,
    pub total_sales: i64,
    /// Cash kept from sales: cash handed over less the change given back.
    pub cash_sales: i64,
    pub card_sales: i64,
    /// Put on customers' accounts (credit book).
    pub credit_sales: i64,
    /// Refunds given in this shift (for sales from any shift).
    pub refund_count: i64,
    pub cash_refunds: i64,
    pub card_refunds: i64,
    /// Refunds taken off customers' accounts: no money moved.
    pub credit_refunds: i64,
    /// Customers paying back their accounts in this shift.
    pub account_cash_received: i64,
    pub account_card_received: i64,
    pub expected_cash: i64,
    /// None until the shift is closed.
    pub counted_cash: Option<i64>,
    pub note: Option<String>,
}

impl ShiftSummary {
    /// Counted less expected: positive is over, negative is short.
    pub fn difference(&self) -> Option<i64> {
        self.counted_cash.map(|c| c - self.expected_cash)
    }
}

/// The cash that should be in the drawer. `cash_in` is cash kept from sales
/// plus cash paid on accounts.
pub(crate) fn expected_cash(opening_cash: i64, cash_in: i64, cash_refunds: i64) -> i64 {
    opening_cash + cash_in - cash_refunds
}

fn check_cash(amount: i64) -> Result<(), String> {
    if amount < 0 {
        Err("A cash amount cannot be negative.".into())
    } else {
        Ok(())
    }
}

/// The id of the open shift, if there is one.
pub(crate) async fn open_shift_id(conn: &mut SqliteConnection) -> Result<Option<i64>, String> {
    sqlx::query_scalar("SELECT id FROM shifts WHERE closed_at IS NULL")
        .fetch_optional(conn)
        .await
        .map_err(db_error)
}

/// Works out a shift's figures from its sales.
pub(crate) async fn summarise(conn: &mut SqliteConnection, shift_id: i64) -> Result<ShiftSummary, String> {
    type ShiftRow = (String, String, Option<String>, Option<String>, i64, Option<i64>, Option<String>);
    let row: Option<ShiftRow> = sqlx::query_as(
        "SELECT o.name, s.opened_at, c.name, s.closed_at, s.opening_cash, s.counted_cash, s.note
         FROM shifts s
         JOIN users o ON o.id = s.user_id
         LEFT JOIN users c ON c.id = s.closed_by
         WHERE s.id = ?",
    )
    .bind(shift_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(db_error)?;
    let Some((opened_by, opened_at, closed_by, closed_at, opening_cash, counted_cash, note)) = row else {
        return Err("That shift does not exist.".into());
    };

    // A sale refunded later still counts as a sale of its shift; the refund
    // counts in the shift it was given. Voided sales never happened.
    let (sale_count, void_count, subtotal, bill_discounts, tax, total_sales): (i64, i64, i64, i64, i64, i64) =
        sqlx::query_as(
            "SELECT
                COALESCE(SUM(status <> 'voided'), 0),
                COALESCE(SUM(status = 'voided'), 0),
                COALESCE(SUM(CASE WHEN status <> 'voided' THEN subtotal END), 0),
                COALESCE(SUM(CASE WHEN status <> 'voided' THEN discount_total END), 0),
                COALESCE(SUM(CASE WHEN status <> 'voided' THEN tax_total END), 0),
                COALESCE(SUM(CASE WHEN status <> 'voided' THEN grand_total END), 0)
             FROM sales WHERE shift_id = ?",
        )
        .bind(shift_id)
        .fetch_one(&mut *conn)
        .await
        .map_err(db_error)?;

    let (cash_sales, card_sales, credit_sales): (i64, i64, i64) = sqlx::query_as(
        "SELECT
            COALESCE(SUM(CASE WHEN p.method = 'cash' THEN p.amount - p.change_given END), 0),
            COALESCE(SUM(CASE WHEN p.method = 'card' THEN p.amount END), 0),
            COALESCE(SUM(CASE WHEN p.method = 'credit' THEN p.amount END), 0)
         FROM payments p JOIN sales s ON s.id = p.sale_id
         WHERE s.shift_id = ? AND s.status <> 'voided'",
    )
    .bind(shift_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(db_error)?;

    let (refund_count, cash_refunds, card_refunds, credit_refunds): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT COUNT(*),
            COALESCE(SUM(CASE WHEN method = 'cash' THEN amount END), 0),
            COALESCE(SUM(CASE WHEN method = 'card' THEN amount END), 0),
            COALESCE(SUM(CASE WHEN method = 'credit' THEN amount END), 0)
         FROM refunds WHERE shift_id = ?",
    )
    .bind(shift_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(db_error)?;

    let (account_cash_received, account_card_received): (i64, i64) = sqlx::query_as(
        "SELECT
            COALESCE(SUM(CASE WHEN method = 'cash' THEN amount END), 0),
            COALESCE(SUM(CASE WHEN method = 'card' THEN amount END), 0)
         FROM credit_payments WHERE shift_id = ?",
    )
    .bind(shift_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(db_error)?;

    Ok(ShiftSummary {
        shift_id,
        opened_by,
        opened_at,
        closed_by,
        closed_at,
        opening_cash,
        sale_count,
        void_count,
        subtotal,
        bill_discounts,
        tax,
        total_sales,
        cash_sales,
        card_sales,
        credit_sales,
        refund_count,
        cash_refunds,
        card_refunds,
        credit_refunds,
        account_cash_received,
        account_card_received,
        expected_cash: expected_cash(opening_cash, cash_sales + account_cash_received, cash_refunds),
        counted_cash,
        note,
    })
}

/// The open shift, without the expected cash: cashiers count blind.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenShift {
    pub shift_id: i64,
    pub user_id: i64,
    pub opened_by: String,
    pub opened_at: String,
    pub opening_cash: i64,
}

async fn load_open_shift(pool: &Pool<Sqlite>) -> Result<Option<OpenShift>, String> {
    let row: Option<(i64, i64, String, String, i64)> = sqlx::query_as(
        "SELECT s.id, s.user_id, u.name, s.opened_at, s.opening_cash
         FROM shifts s JOIN users u ON u.id = s.user_id
         WHERE s.closed_at IS NULL",
    )
    .fetch_optional(pool)
    .await
    .map_err(db_error)?;
    Ok(row.map(|(shift_id, user_id, opened_by, opened_at, opening_cash)| OpenShift {
        shift_id,
        user_id,
        opened_by,
        opened_at,
        opening_cash,
    }))
}

#[tauri::command]
pub async fn current_shift(db: State<'_, DbInstances>, session: State<'_, Session>) -> Result<Option<OpenShift>, String> {
    session.require_user()?;
    load_open_shift(&pool(&db).await?).await
}

#[tauri::command]
pub async fn open_shift(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    opening_cash: i64,
) -> Result<OpenShift, String> {
    let user = session.require_user()?;
    let pool = pool(&db).await?;
    start_shift(&pool, &user, opening_cash).await
}

async fn start_shift(pool: &Pool<Sqlite>, user: &SessionUser, opening_cash: i64) -> Result<OpenShift, String> {
    check_cash(opening_cash)?;
    let mut tx = pool.begin().await.map_err(db_error)?;
    if open_shift_id(&mut tx).await?.is_some() {
        return Err("A shift is already open. Close it first.".into());
    }
    sqlx::query("INSERT INTO shifts (user_id, opening_cash) VALUES (?, ?)")
        .bind(user.id)
        .bind(opening_cash)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    load_open_shift(pool).await?.ok_or_else(|| "The shift was not saved.".into())
}

/// Closes the open shift with the counted cash. Only the user who opened it, or an admin.
#[tauri::command]
pub async fn close_shift(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    counted_cash: i64,
    note: Option<String>,
) -> Result<ShiftSummary, String> {
    let user = session.require_user()?;
    let pool = pool(&db).await?;
    end_shift(&pool, &user, counted_cash, note).await
}

async fn end_shift(
    pool: &Pool<Sqlite>,
    user: &SessionUser,
    counted_cash: i64,
    note: Option<String>,
) -> Result<ShiftSummary, String> {
    check_cash(counted_cash)?;
    let note = note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let mut tx = pool.begin().await.map_err(db_error)?;
    let row: Option<(i64, i64)> = sqlx::query_as("SELECT id, user_id FROM shifts WHERE closed_at IS NULL")
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?;
    let Some((shift_id, opened_by)) = row else {
        return Err("No shift is open.".into());
    };
    if opened_by != user.id && !user.is_admin() {
        return Err("Only the cashier who opened this shift, or an admin, can close it.".into());
    }
    // Worked out inside the same transaction, so no sale can slip in between.
    let summary = summarise(&mut tx, shift_id).await?;
    sqlx::query(
        "UPDATE shifts SET closed_at = datetime('now', 'localtime'), closed_by = ?,
                expected_cash = ?, counted_cash = ?, note = ?
         WHERE id = ?",
    )
    .bind(user.id)
    .bind(summary.expected_cash)
    .bind(counted_cash)
    .bind(&note)
    .bind(shift_id)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?;
    let closed = summarise(&mut tx, shift_id).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(closed)
}

/// A closed shift's Z-report figures, to show again or reprint.
#[tauri::command]
pub async fn shift_summary(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    shift_id: i64,
) -> Result<ShiftSummary, String> {
    let user = session.require_user()?;
    let pool = pool(&db).await?;
    let mut conn = pool.acquire().await.map_err(db_error)?;
    closed_summary_for(&mut conn, &user, shift_id).await
}

/// A cashier sees only shifts they opened; an admin sees any. Open shifts are refused (blind count).
pub(crate) async fn closed_summary_for(
    conn: &mut SqliteConnection,
    user: &SessionUser,
    shift_id: i64,
) -> Result<ShiftSummary, String> {
    let opened_by: Option<i64> = sqlx::query_scalar("SELECT user_id FROM shifts WHERE id = ?")
        .bind(shift_id)
        .fetch_optional(&mut *conn)
        .await
        .map_err(db_error)?;
    match opened_by {
        None => return Err("That shift does not exist.".into()),
        Some(id) if id != user.id && !user.is_admin() => {
            return Err("Only an admin can see another cashier's shift.".into())
        }
        _ => {}
    }
    let summary = summarise(conn, shift_id).await?;
    if summary.closed_at.is_none() {
        return Err("The shift is still open. Close it to see its report.".into());
    }
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sales::{PaymentInput, SaleInput, SaleLineInput, save_sale};
    use crate::test_db;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    fn admin() -> SessionUser {
        SessionUser { id: 1, name: "Owner".into(), role: "admin".into() }
    }

    async fn add_cashier(db: &Pool<Sqlite>) -> SessionUser {
        let id = sqlx::query("INSERT INTO users (name, username, pin_hash, role) VALUES ('Kamal', 'kamal', 'x', 'cashier')")
            .execute(db)
            .await
            .unwrap()
            .last_insert_rowid();
        SessionUser { id, name: "Kamal".into(), role: "cashier".into() }
    }

    async fn sell(db: &Pool<Sqlite>, user: &SessionUser, shift_id: i64, payments: Vec<(&str, i64)>) -> i64 {
        let product: i64 = sqlx::query(
            "INSERT INTO products (name, cost_price, sell_price, stock_qty) VALUES ('Tea', 100, 250, 50)",
        )
        .execute(db)
        .await
        .unwrap()
        .last_insert_rowid();
        let sale = SaleInput {
            user_id: user.id,
            shift_id,
            lines: vec![SaleLineInput { product_id: product, qty: 2, unit_price: 250, line_discount: 0 }],
            bill_discount: 0,
            payments: payments
                .into_iter()
                .map(|(method, amount)| PaymentInput { method: method.into(), amount, reference: None })
                .collect(),
            customer_id: None,
            expected_total: 500,
        };
        save_sale(db, sale).await.unwrap().sale_id
    }

    #[test]
    fn expected_cash_is_float_plus_cash_kept() {
        assert_eq!(expected_cash(5000, 12500, 0), 17500);
        assert_eq!(expected_cash(5000, 12500, 2000), 15500);
        assert_eq!(expected_cash(0, 0, 0), 0);
    }

    #[test]
    fn one_shift_at_a_time() {
        run(async {
            let db = test_db().await;
            let me = admin();
            assert!(start_shift(&db, &me, -1).await.is_err());
            let shift = start_shift(&db, &me, 5000).await.unwrap();
            assert_eq!((shift.opening_cash, shift.opened_by.as_str()), (5000, "Owner"));
            assert_eq!(start_shift(&db, &me, 0).await.unwrap_err(), "A shift is already open. Close it first.");
            // The database refuses a second open shift too.
            assert!(sqlx::query("INSERT INTO shifts (user_id) VALUES (1)").execute(&db).await.is_err());

            end_shift(&db, &me, 5000, None).await.unwrap();
            assert!(load_open_shift(&db).await.unwrap().is_none());
            assert_eq!(end_shift(&db, &me, 0, None).await.unwrap_err(), "No shift is open.");
            assert!(start_shift(&db, &me, 0).await.is_ok());
        });
    }

    #[test]
    fn z_report_figures() {
        run(async {
            let db = test_db().await;
            let me = admin();
            let shift = start_shift(&db, &me, 5000).await.unwrap().shift_id;
            sell(&db, &me, shift, vec![("cash", 1000)]).await; // 500 kept, 500 change
            let by_card = sell(&db, &me, shift, vec![("card", 500)]).await;
            sell(&db, &me, shift, vec![("card", 200), ("cash", 300)]).await;
            let voided = sell(&db, &me, shift, vec![("cash", 500)]).await;
            sqlx::query("UPDATE sales SET status = 'voided' WHERE id = ?").bind(voided).execute(&db).await.unwrap();
            // A fully refunded sale is still a sale of this shift; its refund is counted separately.
            sqlx::query("UPDATE sales SET status = 'refunded' WHERE id = ?").bind(by_card).execute(&db).await.unwrap();
            sqlx::query("INSERT INTO refunds (sale_id, user_id, shift_id, method, amount) VALUES (?, 1, ?, 'card', 500), (?, 1, ?, 'cash', 100)")
                .bind(by_card).bind(shift).bind(by_card).bind(shift)
                .execute(&db).await.unwrap();

            let closed = end_shift(&db, &me, 5700, Some("  short by 1  ".into())).await.unwrap();
            assert_eq!(closed.sale_count, 3);
            assert_eq!(closed.void_count, 1);
            assert_eq!(closed.subtotal, 1500);
            assert_eq!(closed.total_sales, 1500);
            assert_eq!(closed.cash_sales, 800);
            assert_eq!(closed.card_sales, 700);
            assert_eq!((closed.refund_count, closed.cash_refunds, closed.card_refunds), (2, 100, 500));
            assert_eq!(closed.expected_cash, 5700);
            assert_eq!(closed.counted_cash, Some(5700));
            assert_eq!(closed.difference(), Some(0));
            assert_eq!(closed.closed_by.as_deref(), Some("Owner"));
            assert!(closed.closed_at.is_some());
            assert_eq!(closed.note.as_deref(), Some("short by 1"));

            let stored: (i64, i64) = sqlx::query_as("SELECT expected_cash, counted_cash FROM shifts WHERE id = ?")
                .bind(shift)
                .fetch_one(&db)
                .await
                .unwrap();
            assert_eq!(stored, (5700, 5700));
        });
    }

    #[test]
    fn cashiers_close_and_see_only_their_own_shifts() {
        run(async {
            let db = test_db().await;
            let kamal = add_cashier(&db).await;
            let nimal = SessionUser { id: kamal.id + 1, ..kamal.clone() };
            sqlx::query("INSERT INTO users (name, username, pin_hash, role) VALUES ('Nimal', 'nimal', 'x', 'cashier')")
                .execute(&db)
                .await
                .unwrap();

            let shift = start_shift(&db, &kamal, 1000).await.unwrap().shift_id;
            let mut conn = db.acquire().await.unwrap();
            assert!(closed_summary_for(&mut conn, &kamal, shift).await.unwrap_err().contains("still open"));
            drop(conn);
            assert!(end_shift(&db, &nimal, 1000, None).await.unwrap_err().contains("Only the cashier"));
            end_shift(&db, &kamal, 1000, None).await.unwrap();

            let mut conn = db.acquire().await.unwrap();
            assert_eq!(closed_summary_for(&mut conn, &kamal, shift).await.unwrap().difference(), Some(0));
            assert!(closed_summary_for(&mut conn, &nimal, shift).await.is_err());
            assert!(closed_summary_for(&mut conn, &admin(), shift).await.is_ok());
            assert!(closed_summary_for(&mut conn, &admin(), 99).await.is_err());
            drop(conn);

            // An admin can close a cashier's shift.
            start_shift(&db, &kamal, 0).await.unwrap();
            assert!(end_shift(&db, &admin(), 0, None).await.is_ok());
        });
    }
}
