//! The credit book: customer accounts, sales put on an account, and payments
//! made back on it.
//!
//! A customer's balance (what they owe) is never stored; it is worked out from
//!   + credit payments on their sales (voided sales do not count)
//!   - refunds of their sales taken off the account
//!   - payments made on the account (`credit_payments`)
//!
//! Any logged-in user can add customers and take payments: the cashier is the
//! one at the till. Cash paid on an account goes into the open shift's drawer.

use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite, SqliteConnection};
use tauri::State;
use tauri_plugin_sql::DbInstances;

use crate::auth::{Session, SessionUser};
use crate::db::{db_error, pool};
use crate::money::format_amount;
use crate::shift::open_shift_id;

/// What a customer owes, in cents. Negative means the shop owes them.
pub(crate) async fn balance(conn: &mut SqliteConnection, customer_id: i64) -> Result<i64, String> {
    sqlx::query_scalar(
        "SELECT
            (SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN sales s ON s.id = p.sale_id
              WHERE s.customer_id = ?1 AND p.method = 'credit' AND s.status <> 'voided')
          - (SELECT COALESCE(SUM(r.amount), 0) FROM refunds r JOIN sales s ON s.id = r.sale_id
              WHERE s.customer_id = ?1 AND r.method = 'credit')
          - (SELECT COALESCE(SUM(amount), 0) FROM credit_payments WHERE customer_id = ?1)",
    )
    .bind(customer_id)
    .fetch_one(conn)
    .await
    .map_err(db_error)
}

// ---------- Customers ----------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerInput {
    /// None to add a new customer.
    pub id: Option<i64>,
    pub name: String,
    pub phone: Option<String>,
    pub note: Option<String>,
    pub is_active: bool,
}

/// A trimmed name and a phone number with spaces and dashes removed (None if empty).
pub(crate) fn clean_customer(name: &str, phone: Option<&str>) -> Result<(String, Option<String>), String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err("Enter the customer's name.".into());
    }
    if name.chars().count() > 80 {
        return Err("The name is too long.".into());
    }
    let phone: String = phone.unwrap_or("").chars().filter(|c| !matches!(c, ' ' | '-' | '(' | ')')).collect();
    if phone.is_empty() {
        return Ok((name, None));
    }
    let digits = phone.strip_prefix('+').unwrap_or(&phone);
    if !digits.chars().all(|c| c.is_ascii_digit()) || !(7..=15).contains(&digits.len()) {
        return Err("Enter a phone number of 7 to 15 digits, or leave it empty.".into());
    }
    Ok((name, Some(phone)))
}

/// Adds or changes a customer. Returns the customer's id.
#[tauri::command]
pub async fn save_customer(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    customer: CustomerInput,
) -> Result<i64, String> {
    session.require_user()?;
    save_customer_in(&pool(&db).await?, &customer).await
}

pub(crate) async fn save_customer_in(pool: &Pool<Sqlite>, c: &CustomerInput) -> Result<i64, String> {
    let (name, phone) = clean_customer(&c.name, c.phone.as_deref())?;
    let note = c.note.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let mut tx = pool.begin().await.map_err(db_error)?;

    if let Some(phone) = &phone {
        let taken: Option<String> = sqlx::query_scalar("SELECT name FROM customers WHERE phone = ? AND id IS NOT ?")
            .bind(phone)
            .bind(c.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?;
        if let Some(other) = taken {
            return Err(format!("{phone} is already the phone number of {other}."));
        }
    }

    let id = match c.id {
        None => sqlx::query("INSERT INTO customers (name, phone, note, is_active) VALUES (?, ?, ?, ?)")
            .bind(&name)
            .bind(&phone)
            .bind(note)
            .bind(c.is_active)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?
            .last_insert_rowid(),
        Some(id) => {
            if !c.is_active {
                let owed = balance(&mut tx, id).await?;
                if owed != 0 {
                    return Err(format!(
                        "This account still has a balance of {}. Settle it before closing the account.",
                        format_amount(owed)
                    ));
                }
            }
            let done = sqlx::query("UPDATE customers SET name = ?, phone = ?, note = ?, is_active = ? WHERE id = ?")
                .bind(&name)
                .bind(&phone)
                .bind(note)
                .bind(c.is_active)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            if done.rows_affected() == 0 {
                return Err("That customer does not exist.".into());
            }
            id
        }
    };
    tx.commit().await.map_err(db_error)?;
    Ok(id)
}

// ---------- Payments on an account ----------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPaymentInput {
    pub customer_id: i64,
    /// "cash" or "card"
    pub method: String,
    pub amount: i64,
    pub note: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPaymentResult {
    pub payment_id: i64,
    /// What the customer still owes after this payment.
    pub balance: i64,
}

/// Records a payment on a customer's account, in the open shift.
#[tauri::command]
pub async fn receive_account_payment(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    payment: AccountPaymentInput,
) -> Result<AccountPaymentResult, String> {
    let user = session.require_user()?;
    save_account_payment(&pool(&db).await?, &user, &payment).await
}

pub(crate) async fn save_account_payment(
    pool: &Pool<Sqlite>,
    user: &SessionUser,
    p: &AccountPaymentInput,
) -> Result<AccountPaymentResult, String> {
    if p.method != "cash" && p.method != "card" {
        return Err(format!("Unknown payment method: {}", p.method));
    }
    if p.amount <= 0 {
        return Err("Enter the amount paid.".into());
    }
    let mut tx = pool.begin().await.map_err(db_error)?;
    let shift_id = open_shift_id(&mut tx).await?.ok_or("Open a shift before taking a payment.")?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM customers WHERE id = ?")
        .bind(p.customer_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_error)?;
    if exists.is_none() {
        return Err("That customer does not exist.".into());
    }
    let owed = balance(&mut tx, p.customer_id).await?;
    if p.amount > owed {
        return Err(if owed <= 0 {
            "This customer owes nothing.".into()
        } else {
            format!("The customer owes only {}.", format_amount(owed))
        });
    }
    let note = p.note.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let payment_id = sqlx::query(
        "INSERT INTO credit_payments (customer_id, user_id, shift_id, method, amount, note) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(p.customer_id)
    .bind(user.id)
    .bind(shift_id)
    .bind(&p.method)
    .bind(p.amount)
    .bind(note)
    .execute(&mut *tx)
    .await
    .map_err(db_error)?
    .last_insert_rowid();
    tx.commit().await.map_err(db_error)?;
    Ok(AccountPaymentResult { payment_id, balance: owed - p.amount })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::refunds::{save_refund, RefundInput, RefundItemInput};
    use crate::sales::{save_sale, PaymentInput, SaleInput, SaleLineInput};
    use crate::test_db_with_shift;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    fn admin() -> SessionUser {
        SessionUser { id: 1, name: "Owner".into(), role: "admin".into() }
    }

    fn customer(name: &str, phone: Option<&str>) -> CustomerInput {
        CustomerInput { id: None, name: name.into(), phone: phone.map(Into::into), note: None, is_active: true }
    }

    fn pay(method: &str, amount: i64) -> PaymentInput {
        PaymentInput { method: method.into(), amount, reference: None }
    }

    /// Sells `qty` Tea at Rs 2.50 to the customer.
    async fn sell(db: &Pool<Sqlite>, customer_id: Option<i64>, qty: i64, payments: Vec<PaymentInput>) -> Result<i64, String> {
        save_sale(
            db,
            SaleInput {
                user_id: 1,
                shift_id: 1,
                lines: vec![SaleLineInput { product_id: 1, qty, unit_price: 250, line_discount: 0 }],
                bill_discount: 0,
                payments,
                customer_id,
                expected_total: 250 * qty,
            },
        )
        .await
        .map(|r| r.sale_id)
    }

    async fn owed(db: &Pool<Sqlite>, id: i64) -> i64 {
        balance(&mut db.acquire().await.unwrap(), id).await.unwrap()
    }

    #[test]
    fn customer_details_are_cleaned() {
        assert_eq!(clean_customer("  Nimal   Perera ", Some("077 123-4567")).unwrap(), ("Nimal Perera".into(), Some("0771234567".into())));
        assert_eq!(clean_customer("Nimal", Some("+94 77 123 4567")).unwrap().1.as_deref(), Some("+94771234567"));
        assert_eq!(clean_customer("Nimal", Some("  ")).unwrap().1, None);
        assert!(clean_customer("   ", None).is_err());
        assert!(clean_customer("Nimal", Some("12345")).is_err());
        assert!(clean_customer("Nimal", Some("077-ABC-4567")).is_err());
    }

    #[test]
    fn credit_sales_payments_and_refunds_make_the_balance() {
        run(async {
            let db = test_db_with_shift().await;
            sqlx::query("INSERT INTO products (id, name, sell_price, stock_qty) VALUES (1, 'Tea', 250, 100)").execute(&db).await.unwrap();
            let nimal = save_customer_in(&db, &customer("Nimal", Some("0771234567"))).await.unwrap();

            // Credit needs a customer.
            assert!(sell(&db, None, 2, vec![pay("credit", 500)]).await.unwrap_err().contains("Choose the customer"));
            // Credit cannot be more than the bill.
            assert!(sell(&db, Some(nimal), 2, vec![pay("credit", 600)]).await.is_err());

            // Rs 10 bill: Rs 2 cash now, Rs 8 on the account.
            let sale = sell(&db, Some(nimal), 4, vec![pay("cash", 200), pay("credit", 800)]).await.unwrap();
            let stored: Option<i64> = sqlx::query_scalar("SELECT customer_id FROM sales WHERE id = ?").bind(sale).fetch_one(&db).await.unwrap();
            assert_eq!(stored, Some(nimal));
            assert_eq!(owed(&db, nimal).await, 800);

            // A payment of Rs 3 in cash.
            let paid = save_account_payment(&db, &admin(), &AccountPaymentInput { customer_id: nimal, method: "cash".into(), amount: 300, note: None })
                .await
                .unwrap();
            assert_eq!(paid.balance, 500);
            assert_eq!(owed(&db, nimal).await, 500);
            // More than owed is refused.
            let too_much = AccountPaymentInput { customer_id: nimal, method: "card".into(), amount: 501, note: None };
            assert!(save_account_payment(&db, &admin(), &too_much).await.unwrap_err().contains("5.00"));

            // Refunding one Tea onto the account takes Rs 2.50 off.
            let item: i64 = sqlx::query_scalar("SELECT id FROM sale_items WHERE sale_id = ?").bind(sale).fetch_one(&db).await.unwrap();
            let refund = RefundInput {
                sale_id: sale,
                items: vec![RefundItemInput { sale_item_id: item, qty: 1 }],
                method: "credit".into(),
                reason: "Damaged".into(),
                expected_amount: 250,
            };
            save_refund(&db, &admin(), &refund).await.unwrap();
            assert_eq!(owed(&db, nimal).await, 250);

            // At most the credit on the sale (Rs 8) can come off the account: Rs 2.50 already has.
            let rest = RefundInput { items: vec![RefundItemInput { sale_item_id: item, qty: 3 }], expected_amount: 750, ..refund.clone() };
            assert!(save_refund(&db, &admin(), &rest).await.unwrap_err().contains("5.50"));

            // A cash sale cannot be refunded onto an account.
            let cash_sale = sell(&db, Some(nimal), 1, vec![pay("cash", 250)]).await.unwrap();
            let cash_item: i64 = sqlx::query_scalar("SELECT id FROM sale_items WHERE sale_id = ?").bind(cash_sale).fetch_one(&db).await.unwrap();
            let wrong = RefundInput {
                sale_id: cash_sale,
                items: vec![RefundItemInput { sale_item_id: cash_item, qty: 1 }],
                expected_amount: 250,
                ..refund.clone()
            };
            assert!(save_refund(&db, &admin(), &wrong).await.unwrap_err().contains("not on credit"));
        });
    }

    #[test]
    fn accounts_with_a_balance_stay_open_and_phones_are_unique() {
        run(async {
            let db = test_db_with_shift().await;
            sqlx::query("INSERT INTO products (id, name, sell_price, stock_qty) VALUES (1, 'Tea', 250, 100)").execute(&db).await.unwrap();
            let nimal = save_customer_in(&db, &customer("Nimal", Some("0771234567"))).await.unwrap();
            let err = save_customer_in(&db, &customer("Sunil", Some("077 123 4567"))).await.unwrap_err();
            assert!(err.contains("Nimal"), "{err}");

            sell(&db, Some(nimal), 1, vec![pay("credit", 250)]).await.unwrap();
            let close = CustomerInput { id: Some(nimal), is_active: false, ..customer("Nimal", Some("0771234567")) };
            assert!(save_customer_in(&db, &close).await.unwrap_err().contains("2.50"));

            save_account_payment(&db, &admin(), &AccountPaymentInput { customer_id: nimal, method: "cash".into(), amount: 250, note: None })
                .await
                .unwrap();
            assert_eq!(save_customer_in(&db, &close).await.unwrap(), nimal);
            // A closed account cannot buy on credit.
            assert!(sell(&db, Some(nimal), 1, vec![pay("credit", 250)]).await.unwrap_err().contains("closed"));
        });
    }

    #[test]
    fn account_payments_count_in_the_shift() {
        run(async {
            let db = test_db_with_shift().await;
            sqlx::query("INSERT INTO products (id, name, sell_price, stock_qty) VALUES (1, 'Tea', 250, 100)").execute(&db).await.unwrap();
            sqlx::query("UPDATE shifts SET opening_cash = 1000 WHERE id = 1").execute(&db).await.unwrap();
            let nimal = save_customer_in(&db, &customer("Nimal", None)).await.unwrap();
            sell(&db, Some(nimal), 4, vec![pay("credit", 1000)]).await.unwrap();
            for (method, amount) in [("cash", 300), ("card", 200)] {
                let p = AccountPaymentInput { customer_id: nimal, method: method.into(), amount, note: None };
                save_account_payment(&db, &admin(), &p).await.unwrap();
            }
            let z = crate::shift::summarise(&mut db.acquire().await.unwrap(), 1).await.unwrap();
            assert_eq!((z.credit_sales, z.account_cash_received, z.account_card_received), (1000, 300, 200));
            assert_eq!(z.total_sales, 1000);
            // Only the cash paid on the account is in the drawer.
            assert_eq!(z.expected_cash, 1300);
        });
    }
}
