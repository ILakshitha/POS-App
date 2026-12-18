//! Sends ESC/POS receipts to the printer named in settings.
//!
//! - `printer_type = "usb"`: on Linux, write to a device file such as /dev/usb/lp0;
//!   on Windows, raw-print through the spooler to the printer with that name.
//! - `printer_type = "network"`: TCP to `host:port` (port 9100 if none is given).

use std::io::Write;
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use sqlx::{Pool, Sqlite};
use tauri::State;
use tauri_plugin_sql::DbInstances;

use crate::auth::Session;
use crate::db::{db_error, pool};
use crate::shift::{closed_summary_for, open_shift_id};
use crate::receipt::{self, Receipt, ReceiptItem, ReceiptPayment, Shop};

#[derive(Debug, Clone, PartialEq)]
pub enum Target {
    /// A device file (Linux /dev/usb/lp0) or, on Windows, a printer name.
    Usb(String),
    /// host:port of a LAN printer.
    Network(String),
}

impl Target {
    pub fn from_settings(printer_type: &str, address: &str) -> Result<Target, String> {
        let address = address.trim();
        match printer_type {
            "network" => {
                if address.is_empty() {
                    return Err("Enter the printer's IP address in Settings.".into());
                }
                Ok(Target::Network(if address.contains(':') { address.to_string() } else { format!("{address}:9100") }))
            }
            "usb" => {
                if address.is_empty() {
                    if cfg!(windows) {
                        return Err("Enter the printer's name, as Windows shows it, in Settings.".into());
                    }
                    return Ok(Target::Usb("/dev/usb/lp0".into()));
                }
                Ok(Target::Usb(address.to_string()))
            }
            other => Err(format!("Unknown printer type: {other}")),
        }
    }

    pub fn describe(&self) -> String {
        match self {
            Target::Usb(a) | Target::Network(a) => a.clone(),
        }
    }
}

pub fn send(target: &Target, bytes: &[u8]) -> Result<(), String> {
    match target {
        Target::Network(addr) => send_tcp(addr, bytes),
        Target::Usb(name) => send_usb(name, bytes),
    }
}

fn send_tcp(addr: &str, bytes: &[u8]) -> Result<(), String> {
    let socket = addr
        .to_socket_addrs()
        .map_err(|e| format!("Printer address {addr} is not valid: {e}"))?
        .next()
        .ok_or_else(|| format!("Printer address {addr} is not valid."))?;
    let mut stream = TcpStream::connect_timeout(&socket, Duration::from_secs(3))
        .map_err(|e| format!("Could not reach the printer at {addr}: {e}"))?;
    stream.set_write_timeout(Some(Duration::from_secs(5))).ok();
    stream.write_all(bytes).and_then(|_| stream.flush()).map_err(|e| format!("Printing to {addr} failed: {e}"))
}

#[cfg(not(windows))]
fn send_usb(path: &str, bytes: &[u8]) -> Result<(), String> {
    let mut file = std::fs::OpenOptions::new().write(true).open(path).map_err(|e| {
        let hint = if e.kind() == std::io::ErrorKind::PermissionDenied {
            " Add your user to the 'lp' group (sudo usermod -aG lp $USER), then log out and in."
        } else if e.kind() == std::io::ErrorKind::NotFound {
            " Check the printer is on and plugged in."
        } else {
            ""
        };
        format!("Could not open the printer at {path}: {e}.{hint}")
    })?;
    file.write_all(bytes).and_then(|_| file.flush()).map_err(|e| format!("Printing to {path} failed: {e}"))
}

/// Raw printing through the Windows spooler: OpenPrinter, StartDocPrinter("RAW"), WritePrinter.
#[cfg(windows)]
fn send_usb(printer_name: &str, bytes: &[u8]) -> Result<(), String> {
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, DOC_INFO_1W, EndDocPrinter, EndPagePrinter, OpenPrinterW, PRINTER_HANDLE, StartDocPrinterW,
        StartPagePrinter, WritePrinter,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    let last_error = || std::io::Error::last_os_error().to_string();

    let name = wide(printer_name);
    let mut doc_name = wide("POS receipt");
    let mut data_type = wide("RAW");
    let mut handle = PRINTER_HANDLE { Value: std::ptr::null_mut() };

    // SAFETY: every pointer passed is valid for the call, the strings are NUL-terminated
    // UTF-16 that outlive the calls, and the handle is closed on every path below.
    unsafe {
        if OpenPrinterW(name.as_ptr(), &mut handle, std::ptr::null()) == 0 {
            return Err(format!("Could not open the printer \"{printer_name}\": {}", last_error()));
        }
        let doc = DOC_INFO_1W { pDocName: doc_name.as_mut_ptr(), pOutputFile: std::ptr::null_mut(), pDatatype: data_type.as_mut_ptr() };
        let result = (|| {
            if StartDocPrinterW(handle, 1, &doc as *const DOC_INFO_1W as *const _) == 0 {
                return Err(format!("Could not start printing: {}", last_error()));
            }
            if StartPagePrinter(handle) == 0 {
                EndDocPrinter(handle);
                return Err(format!("Could not start printing: {}", last_error()));
            }
            let mut written: u32 = 0;
            let ok = WritePrinter(handle, bytes.as_ptr() as *const _, bytes.len() as u32, &mut written);
            EndPagePrinter(handle);
            EndDocPrinter(handle);
            if ok == 0 || written as usize != bytes.len() {
                return Err(format!("Printing to \"{printer_name}\" failed: {}", last_error()));
            }
            Ok(())
        })();
        ClosePrinter(handle);
        result
    }
}

// ---------- Settings and receipt data ----------

pub struct PrinterSettings {
    pub target: Result<Target, String>,
    pub columns: usize,
    pub drawer_on_cash: bool,
    pub shop: Shop,
}

pub async fn load_settings(pool: &Pool<Sqlite>) -> Result<PrinterSettings, String> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM settings").fetch_all(pool).await.map_err(db_error)?;
    let get = |key: &str| rows.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).unwrap_or_default();
    Ok(PrinterSettings {
        target: Target::from_settings(&get("printer_type"), &get("printer_address")),
        columns: receipt::columns_for(get("paper_width_mm").parse().unwrap_or(80)),
        drawer_on_cash: get("cash_drawer_kick") != "0",
        shop: Shop {
            name: get("shop_name"),
            address: get("shop_address"),
            phone: get("shop_phone"),
            footer: get("receipt_footer"),
            currency: Some(get("currency")).filter(|c| !c.is_empty()).unwrap_or_else(|| "Rs".into()),
        },
    })
}

/// Reads a saved sale as a receipt. Returns the receipt and whether any of it was paid in cash.
pub async fn load_receipt(pool: &Pool<Sqlite>, sale_id: i64, shop: Shop) -> Result<(Receipt, bool), String> {
    let sale: Option<(String, String, String, i64, i64, i64, i64, String)> = sqlx::query_as(
        "SELECT s.invoice_no, s.created_at, u.name, s.subtotal, s.discount_total, s.tax_total, s.grand_total, s.status
         FROM sales s JOIN users u ON u.id = s.user_id WHERE s.id = ?",
    )
    .bind(sale_id)
    .fetch_optional(pool)
    .await
    .map_err(db_error)?;
    let (invoice_no, created_at, cashier, subtotal, bill_discount, tax_total, grand_total, status) =
        sale.ok_or("That sale does not exist.")?;
    let customer: Option<String> = sqlx::query_scalar(
        "SELECT c.name FROM sales s JOIN customers c ON c.id = s.customer_id WHERE s.id = ?",
    )
    .bind(sale_id)
    .fetch_optional(pool)
    .await
    .map_err(db_error)?;

    let items: Vec<(String, i64, i64, i64)> = sqlx::query_as(
        "SELECT product_name, qty, unit_price, line_discount FROM sale_items WHERE sale_id = ? ORDER BY id",
    )
    .bind(sale_id)
    .fetch_all(pool)
    .await
    .map_err(db_error)?;
    let payments: Vec<(String, i64, i64, Option<String>)> =
        sqlx::query_as("SELECT method, amount, change_given, reference FROM payments WHERE sale_id = ? ORDER BY id")
            .bind(sale_id)
            .fetch_all(pool)
            .await
            .map_err(db_error)?;

    let paid_cash = payments.iter().any(|(m, ..)| m == "cash");
    let receipt = Receipt {
        shop,
        invoice_no,
        created_at,
        cashier,
        items: items
            .into_iter()
            .map(|(name, qty, unit_price, line_discount)| ReceiptItem { name, qty, unit_price, line_discount })
            .collect(),
        subtotal,
        bill_discount,
        tax_total,
        grand_total,
        payments: payments
            .into_iter()
            .map(|(method, amount, change_given, reference)| ReceiptPayment { method, amount, change_given, reference })
            .collect(),
        customer,
        banner: match status.as_str() {
            "voided" => Some("VOID".into()),
            "refunded" => Some("REFUNDED".into()),
            _ => None,
        },
    };
    Ok((receipt, paid_cash))
}

/// Runs blocking printer I/O off the async runtime.
async fn send_blocking(target: Target, bytes: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || send(&target, &bytes))
        .await
        .map_err(|e| format!("Printing stopped unexpectedly: {e}"))?
}

// ---------- Commands ----------

/// The newest sale, and the newest account payment, whose slip has opened the
/// drawer. Registered with `.manage()`. Each opens the drawer once at most, so
/// printing it again cannot be used to open the drawer without taking money.
#[derive(Default)]
pub struct DrawerGuard(std::sync::Mutex<Claims>);

#[derive(Default)]
struct Claims {
    /// (newest id, the newest before it): the second is put back if printing fails.
    sale: (i64, i64),
    payment: (i64, i64),
}

impl Claims {
    fn get(&mut self, payment: bool) -> &mut (i64, i64) {
        if payment {
            &mut self.payment
        } else {
            &mut self.sale
        }
    }
}

impl DrawerGuard {
    fn lock(&self) -> std::sync::MutexGuard<'_, Claims> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// True, and remembered, if `id` is newer than any that has opened the drawer.
    fn take(&self, payment: bool, id: i64) -> bool {
        let mut claims = self.lock();
        let slot = claims.get(payment);
        if id > slot.0 {
            *slot = (id, slot.0);
            true
        } else {
            false
        }
    }

    /// Gives the claim back when printing failed, so printing again can open the drawer.
    fn give_back(&self, payment: bool, id: i64) {
        let mut claims = self.lock();
        let slot = claims.get(payment);
        if slot.0 == id {
            slot.0 = slot.1;
        }
    }

    fn claim(&self, sale_id: i64) -> bool {
        self.take(false, sale_id)
    }

    fn release(&self, sale_id: i64) {
        self.give_back(false, sale_id)
    }

    fn claim_payment(&self, payment_id: i64) -> bool {
        self.take(true, payment_id)
    }

    fn release_payment(&self, payment_id: i64) {
        self.give_back(true, payment_id)
    }
}

/// Prints a sale's receipt. `reprint` adds a REPRINT banner and never opens the drawer.
/// Otherwise the drawer opens if the sale was paid partly in cash, belongs to the
/// open shift, has not opened the drawer before, and the setting allows it.
#[tauri::command]
pub async fn print_receipt(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    guard: State<'_, DrawerGuard>,
    sale_id: i64,
    reprint: bool,
) -> Result<(), String> {
    session.require_user()?;
    let pool = pool(&db).await?;
    let settings = load_settings(&pool).await?;
    let target = settings.target?;
    let (mut receipt, paid_cash) = load_receipt(&pool, sale_id, settings.shop).await?;
    if reprint && receipt.banner.is_none() {
        receipt.banner = Some("REPRINT".into());
    }
    let mut kick = !reprint && paid_cash && settings.drawer_on_cash && receipt.banner.is_none();
    if kick {
        let mut conn = pool.acquire().await.map_err(db_error)?;
        let sale_shift: Option<i64> = sqlx::query_scalar("SELECT shift_id FROM sales WHERE id = ?")
            .bind(sale_id)
            .fetch_one(&mut *conn)
            .await
            .map_err(db_error)?;
        kick = sale_shift.is_some() && sale_shift == open_shift_id(&mut conn).await? && guard.claim(sale_id);
    }
    let sent = send_blocking(target, receipt_job(&receipt, settings.columns, kick)).await;
    if sent.is_err() && kick {
        guard.release(sale_id);
    }
    sent
}

/// Prints the slip for a payment on a customer's account. The first print of a
/// cash payment taken in the open shift opens the drawer (if the setting allows).
#[tauri::command]
pub async fn print_account_payment(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    guard: State<'_, DrawerGuard>,
    payment_id: i64,
    reprint: bool,
) -> Result<(), String> {
    session.require_user()?;
    let pool = pool(&db).await?;
    let settings = load_settings(&pool).await?;
    let target = settings.target?;
    let mut conn = pool.acquire().await.map_err(db_error)?;
    type Row = (i64, i64, String, String, i64, String, String);
    let row: Option<Row> = sqlx::query_as(
        "SELECT cp.customer_id, cp.amount, cp.method, cp.created_at, cp.shift_id, c.name, u.name
         FROM credit_payments cp
         JOIN customers c ON c.id = cp.customer_id
         JOIN users u ON u.id = cp.user_id
         WHERE cp.id = ?",
    )
    .bind(payment_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(db_error)?;
    let (customer_id, amount, method, created_at, shift_id, customer, cashier) = row.ok_or("That payment does not exist.")?;
    let slip = receipt::AccountPaymentSlip {
        payment_id,
        customer,
        amount,
        method,
        created_at,
        cashier,
        balance: crate::credit::balance(&mut conn, customer_id).await?,
    };
    let kick = !reprint
        && slip.method == "cash"
        && settings.drawer_on_cash
        && open_shift_id(&mut conn).await? == Some(shift_id)
        && guard.claim_payment(payment_id);
    drop(conn);
    let mut bytes = receipt::render_account_payment(&settings.shop, &slip, settings.columns, reprint);
    if kick {
        bytes.extend_from_slice(receipt::DRAWER_KICK);
    }
    let sent = send_blocking(target, bytes).await;
    if sent.is_err() && kick {
        guard.release_payment(payment_id);
    }
    sent
}

/// Prints the Z-report of a closed shift.
#[tauri::command]
pub async fn print_z_report(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    shift_id: i64,
    reprint: bool,
) -> Result<(), String> {
    let user = session.require_user()?;
    let pool = pool(&db).await?;
    let mut conn = pool.acquire().await.map_err(db_error)?;
    let summary = closed_summary_for(&mut conn, &user, shift_id).await?;
    drop(conn);
    let settings = load_settings(&pool).await?;
    let target = settings.target?;
    let bytes = receipt::render_z_report(&settings.shop, &summary, settings.columns, reprint);
    send_blocking(target, bytes).await
}

/// The receipt bytes, with the drawer kick after the paper cut when `kick` is set.
fn receipt_job(receipt: &receipt::Receipt, columns: usize, kick: bool) -> Vec<u8> {
    let mut bytes = receipt::render(receipt, columns);
    if kick {
        bytes.extend_from_slice(receipt::DRAWER_KICK);
    }
    bytes
}

#[tauri::command]
pub async fn print_test_page(db: State<'_, DbInstances>, session: State<'_, Session>) -> Result<(), String> {
    session.require_admin()?;
    let settings = load_settings(&pool(&db).await?).await?;
    let target = settings.target?;
    let bytes = receipt::render_test_page(&settings.shop, settings.columns, &target.describe());
    send_blocking(target, bytes).await
}

/// Opens the drawer with no sale: admin only.
#[tauri::command]
pub async fn open_cash_drawer(db: State<'_, DbInstances>, session: State<'_, Session>) -> Result<(), String> {
    session.require_admin()?;
    let settings = load_settings(&pool(&db).await?).await?;
    send_blocking(settings.target?, receipt::DRAWER_KICK.to_vec()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sales::{PaymentInput, SaleInput, SaleLineInput, save_sale};
    use crate::test_db_with_shift;
    use std::io::Read;
    use std::net::TcpListener;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    #[test]
    fn drawer_opens_once_per_new_sale() {
        let guard = DrawerGuard::default();
        assert!(guard.claim(5));
        assert!(!guard.claim(5));
        assert!(!guard.claim(3));
        assert!(guard.claim(6));

        // A failed print gives the claim back, to the sale before it.
        guard.release(6);
        assert!(!guard.claim(5));
        assert!(guard.claim(6));
        // Releasing an older sale changes nothing.
        guard.release(5);
        assert!(!guard.claim(6));

        // Account payments are counted on their own.
        assert!(guard.claim_payment(1));
        assert!(!guard.claim_payment(1));
        guard.release_payment(1);
        assert!(guard.claim_payment(1));
    }

    #[test]
    fn targets_from_settings() {
        assert_eq!(Target::from_settings("network", "192.168.1.50"), Ok(Target::Network("192.168.1.50:9100".into())));
        assert_eq!(Target::from_settings("network", " 10.0.0.9:9101 "), Ok(Target::Network("10.0.0.9:9101".into())));
        assert!(Target::from_settings("network", "").is_err());
        assert_eq!(Target::from_settings("usb", "/dev/usb/lp1"), Ok(Target::Usb("/dev/usb/lp1".into())));
        #[cfg(not(windows))]
        assert_eq!(Target::from_settings("usb", ""), Ok(Target::Usb("/dev/usb/lp0".into())));
        assert!(Target::from_settings("bluetooth", "x").is_err());
    }

    #[test]
    fn sends_bytes_over_tcp() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let reader = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            conn.read_to_end(&mut got).unwrap();
            got
        });
        send(&Target::Network(addr), b"hello printer").unwrap();
        assert_eq!(reader.join().unwrap(), b"hello printer");
    }

    #[test]
    fn unreachable_network_printer_is_a_clear_error() {
        // Port 9 on localhost is almost never open.
        let err = send(&Target::Network("127.0.0.1:9".into()), b"x").unwrap_err();
        assert!(err.contains("Could not reach the printer"), "{err}");
    }

    #[cfg(not(windows))]
    #[test]
    fn writes_to_a_device_file() {
        let path = std::env::temp_dir().join(format!("pos-printer-test-{}", std::process::id()));
        std::fs::write(&path, b"").unwrap();
        send(&Target::Usb(path.to_string_lossy().into()), b"\x1b@receipt").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"\x1b@receipt");
        std::fs::remove_file(&path).unwrap();
        let err = send(&Target::Usb("/dev/usb/does-not-exist".into()), b"x").unwrap_err();
        assert!(err.contains("plugged in"), "{err}");
    }

    #[test]
    fn loads_a_saved_sale_as_a_receipt() {
        run(async {
            let db = test_db_with_shift().await;
            sqlx::query("UPDATE settings SET value = 'Lanka Mini Mart' WHERE key = 'shop_name'").execute(&db).await.unwrap();
            let id = sqlx::query("INSERT INTO products (name, sell_price, stock_qty) VALUES ('Soap', 12000, 5)")
                .execute(&db)
                .await
                .unwrap()
                .last_insert_rowid();
            let sale = save_sale(
                &db,
                SaleInput {
                    user_id: 1,
                    shift_id: 1,
                    lines: vec![SaleLineInput { product_id: id, qty: 2, unit_price: 12000, line_discount: 0 }],
                    bill_discount: 0,
                    payments: vec![PaymentInput { method: "cash".into(), amount: 25000, reference: None }],
                    customer_id: None,
                    expected_total: 24000,
                },
            )
            .await
            .unwrap();

            let settings = load_settings(&db).await.unwrap();
            assert_eq!(settings.columns, 48);
            assert!(settings.drawer_on_cash);
            let (receipt, paid_cash) = load_receipt(&db, sale.sale_id, settings.shop).await.unwrap();
            assert!(paid_cash);
            assert_eq!(receipt.shop.name, "Lanka Mini Mart");
            assert_eq!(receipt.invoice_no, sale.invoice_no);
            assert_eq!(receipt.cashier, "Owner");
            assert_eq!(receipt.items.len(), 1);
            assert_eq!(receipt.payments[0].change_given, 1000);
            assert!(receipt.banner.is_none());
            assert!(!receipt::render(&receipt, 48).is_empty());

            // The drawer kick comes last, after the paper cut.
            let plain = receipt_job(&receipt, 48, false);
            let kicked = receipt_job(&receipt, 48, true);
            assert!(!plain.ends_with(receipt::DRAWER_KICK));
            assert!(kicked.ends_with(receipt::DRAWER_KICK));
            assert_eq!(&kicked[..plain.len()], &plain[..]);

            assert!(load_receipt(&db, 999, receipt.shop.clone()).await.is_err());
        });
    }
}
