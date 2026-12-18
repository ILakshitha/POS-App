//! Builds 80 mm (or 58 mm) ESC/POS receipts. Pure: takes the receipt data and
//! returns the bytes to send to the printer, so it can be tested without one.

use crate::money::{format_amount, format_money};
use crate::shift::ShiftSummary;

// ESC/POS commands.
const INIT: &[u8] = &[0x1B, 0x40]; // ESC @
const CODE_PAGE_437: &[u8] = &[0x1B, 0x74, 0x00]; // ESC t 0
const ALIGN_LEFT: &[u8] = &[0x1B, 0x61, 0x00];
const ALIGN_CENTER: &[u8] = &[0x1B, 0x61, 0x01];
const BOLD_ON: &[u8] = &[0x1B, 0x45, 0x01];
const BOLD_OFF: &[u8] = &[0x1B, 0x45, 0x00];
const DOUBLE_SIZE: &[u8] = &[0x1D, 0x21, 0x11]; // GS ! : double width and height
const DOUBLE_HEIGHT: &[u8] = &[0x1D, 0x21, 0x01];
const NORMAL_SIZE: &[u8] = &[0x1D, 0x21, 0x00];
/// Feed and partial cut: GS V 66 n.
const FEED_AND_CUT: &[u8] = &[0x1D, 0x56, 0x42, 0x03];
/// Pulse drawer pin 2: ESC p 0 t1 t2 (25 x 2 ms on, 250 x 2 ms off).
pub const DRAWER_KICK: &[u8] = &[0x1B, 0x70, 0x00, 0x19, 0xFA];

#[derive(Debug, Clone)]
pub struct Shop {
    pub name: String,
    pub address: String,
    pub phone: String,
    pub footer: String,
    pub currency: String,
}

#[derive(Debug, Clone)]
pub struct ReceiptItem {
    pub name: String,
    pub qty: i64,
    pub unit_price: i64,
    pub line_discount: i64,
}

#[derive(Debug, Clone)]
pub struct ReceiptPayment {
    pub method: String,
    pub amount: i64,
    pub change_given: i64,
    pub reference: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Receipt {
    pub shop: Shop,
    pub invoice_no: String,
    pub created_at: String, // "YYYY-MM-DD HH:MM:SS"
    pub cashier: String,
    pub items: Vec<ReceiptItem>,
    pub subtotal: i64,
    pub bill_discount: i64,
    pub tax_total: i64,
    pub grand_total: i64,
    pub payments: Vec<ReceiptPayment>,
    /// The customer whose account the sale is on, if any.
    pub customer: Option<String>,
    /// Printed in large letters at the top, e.g. "REPRINT" or "VOID".
    pub banner: Option<String>,
}

/// Characters per line in the printer's normal font for a paper width.
pub fn columns_for(paper_width_mm: i64) -> usize {
    if paper_width_mm <= 58 { 32 } else { 48 }
}

/// Thermal printers use a single-byte code page: keep printable ASCII, replace the rest.
fn ascii(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            ' '..='~' => c,
            '\u{2013}' | '\u{2014}' | '\u{2212}' => '-',
            '\u{2018}' | '\u{2019}' => '\'',
            '\u{201C}' | '\u{201D}' => '"',
            _ => '?',
        })
        .collect()
}

/// Splits text into lines of at most `width` characters, breaking at spaces where possible.
pub fn wrap(text: &str, width: usize) -> Vec<String> {
    let mut lines = Vec::new();
    let mut line = String::new();
    for word in ascii(text).split_whitespace() {
        let mut word = word.to_string();
        while word.len() > width {
            if !line.is_empty() {
                lines.push(std::mem::take(&mut line));
            }
            let rest = word.split_off(width);
            lines.push(word);
            word = rest;
        }
        let needed = if line.is_empty() { word.len() } else { line.len() + 1 + word.len() };
        if needed > width {
            lines.push(std::mem::take(&mut line));
        }
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(&word);
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
}

/// "left ........ right" padded to exactly `width` characters. Left text is cut if needed.
pub fn two_columns(left: &str, right: &str, width: usize) -> String {
    let left = ascii(left);
    let right = ascii(right);
    let room = width.saturating_sub(right.len() + 1);
    let left: String = left.chars().take(room).collect();
    format!("{left}{}{right}", " ".repeat(width - left.len() - right.len()))
}

struct Out {
    bytes: Vec<u8>,
    width: usize,
}

impl Out {
    fn raw(&mut self, b: &[u8]) {
        self.bytes.extend_from_slice(b);
    }
    fn line(&mut self, text: &str) {
        self.bytes.extend_from_slice(ascii(text).as_bytes());
        self.bytes.push(b'\n');
    }
    fn rule(&mut self) {
        let rule = "-".repeat(self.width);
        self.line(&rule);
    }
    fn pair(&mut self, left: &str, right: &str) {
        let text = two_columns(left, right, self.width);
        self.line(&text);
    }
}

fn method_label(method: &str) -> &str {
    match method {
        "cash" => "Cash",
        "card" => "Card",
        "credit" => "On credit",
        other => other,
    }
}

/// The ESC/POS bytes for a receipt. Add `DRAWER_KICK` separately if the drawer should open.
/// Banner (if any), shop name, address and phone, then a rule.
fn shop_header(o: &mut Out, shop: &Shop, banner: Option<&str>) {
    let columns = o.width;
    o.raw(ALIGN_CENTER);
    if let Some(banner) = banner {
        o.raw(DOUBLE_SIZE);
        o.raw(BOLD_ON);
        o.line(banner);
        o.raw(BOLD_OFF);
        o.raw(NORMAL_SIZE);
    }
    o.raw(BOLD_ON);
    o.raw(DOUBLE_HEIGHT);
    for l in wrap(&shop.name, columns) {
        o.line(&l);
    }
    o.raw(NORMAL_SIZE);
    o.raw(BOLD_OFF);
    for part in shop.address.lines().filter(|l| !l.trim().is_empty()) {
        for l in wrap(part, columns) {
            o.line(&l);
        }
    }
    if !shop.phone.trim().is_empty() {
        o.line(&format!("Tel: {}", shop.phone.trim()));
    }
    o.raw(ALIGN_LEFT);
    o.rule();
}

/// A payment made on a customer's account.
#[derive(Debug, Clone)]
pub struct AccountPaymentSlip {
    pub payment_id: i64,
    pub customer: String,
    pub amount: i64,
    pub method: String,
    pub created_at: String,
    pub cashier: String,
    /// What the customer owes now.
    pub balance: i64,
}

/// The slip given to a customer who pays on their account.
pub fn render_account_payment(shop: &Shop, slip: &AccountPaymentSlip, columns: usize, reprint: bool) -> Vec<u8> {
    let mut o = Out { bytes: Vec::with_capacity(1024), width: columns };
    o.raw(INIT);
    o.raw(CODE_PAGE_437);
    shop_header(&mut o, shop, reprint.then_some("REPRINT"));
    o.raw(ALIGN_CENTER);
    o.raw(BOLD_ON);
    o.line("ACCOUNT PAYMENT");
    o.raw(BOLD_OFF);
    o.raw(ALIGN_LEFT);
    o.rule();
    o.pair("Receipt", &format!("PAY-{:05}", slip.payment_id));
    o.pair("Date", slip.created_at.get(..16).unwrap_or(&slip.created_at));
    o.pair("Cashier", &slip.cashier);
    for l in wrap(&format!("Customer: {}", slip.customer), columns) {
        o.line(&l);
    }
    o.rule();
    o.raw(BOLD_ON);
    o.raw(DOUBLE_HEIGHT);
    o.pair("PAID", &format_money(slip.amount, &shop.currency));
    o.raw(NORMAL_SIZE);
    o.raw(BOLD_OFF);
    o.pair("Paid by", method_label(&slip.method));
    o.rule();
    o.raw(BOLD_ON);
    if slip.balance > 0 {
        o.pair("Balance owed", &format_money(slip.balance, &shop.currency));
    } else {
        o.pair("Balance owed", "Nothing");
    }
    o.raw(BOLD_OFF);
    o.raw(b"\n\n\n");
    o.raw(FEED_AND_CUT);
    o.bytes
}

pub fn render(receipt: &Receipt, columns: usize) -> Vec<u8> {
    let mut o = Out { bytes: Vec::with_capacity(2048), width: columns };
    let shop = &receipt.shop;

    o.raw(INIT);
    o.raw(CODE_PAGE_437);

    shop_header(&mut o, shop, receipt.banner.as_deref());
    o.pair("Invoice", &receipt.invoice_no);
    o.pair("Date", receipt.created_at.get(..16).unwrap_or(&receipt.created_at));
    o.pair("Cashier", &receipt.cashier);
    o.rule();

    // Items
    for item in &receipt.items {
        for l in wrap(&item.name, columns) {
            o.line(&l);
        }
        let qty_price = format!("  {} x {}", item.qty, format_amount(item.unit_price));
        o.pair(&qty_price, &format_amount(item.unit_price * item.qty));
        if item.line_discount > 0 {
            o.pair("  Discount", &format!("-{}", format_amount(item.line_discount)));
        }
    }
    o.rule();

    // Totals
    o.pair("Subtotal", &format_amount(receipt.subtotal));
    if receipt.bill_discount > 0 {
        o.pair("Bill discount", &format!("-{}", format_amount(receipt.bill_discount)));
    }
    if receipt.tax_total > 0 {
        o.pair("Tax", &format_amount(receipt.tax_total));
    }
    o.raw(BOLD_ON);
    o.raw(DOUBLE_HEIGHT);
    o.pair("TOTAL", &format_money(receipt.grand_total, &shop.currency));
    o.raw(NORMAL_SIZE);
    o.raw(BOLD_OFF);
    let items: i64 = receipt.items.iter().map(|i| i.qty).sum();
    o.line(&format!("{items} {}", if items == 1 { "item" } else { "items" }));
    o.rule();

    // Payments
    let mut change = 0;
    for p in &receipt.payments {
        let label = match p.reference.as_deref().filter(|r| !r.is_empty()) {
            Some(r) => format!("{} ({r})", method_label(&p.method)),
            None => method_label(&p.method).to_string(),
        };
        o.pair(&label, &format_amount(p.amount));
        change += p.change_given;
    }
    if change > 0 {
        o.raw(BOLD_ON);
        o.pair("Change", &format_amount(change));
        o.raw(BOLD_OFF);
    }
    if let Some(customer) = receipt.customer.as_deref() {
        o.rule();
        for l in wrap(&format!("Customer: {customer}"), columns) {
            o.line(&l);
        }
        if receipt.payments.iter().any(|p| p.method == "credit") {
            o.raw(b"\n");
            o.line("Signature: _____________________");
        }
    }

    // Footer
    if !shop.footer.trim().is_empty() {
        o.rule();
        o.raw(ALIGN_CENTER);
        for part in shop.footer.lines() {
            for l in wrap(part, columns) {
                o.line(&l);
            }
        }
        o.raw(ALIGN_LEFT);
    }
    o.raw(b"\n\n\n");
    o.raw(FEED_AND_CUT);
    o.bytes
}

/// A short page to check the printer, paper width and cutter.
pub fn render_test_page(shop: &Shop, columns: usize, target: &str) -> Vec<u8> {
    let mut o = Out { bytes: Vec::new(), width: columns };
    o.raw(INIT);
    o.raw(CODE_PAGE_437);
    o.raw(ALIGN_CENTER);
    o.raw(BOLD_ON);
    o.raw(DOUBLE_SIZE);
    o.line("TEST PRINT");
    o.raw(NORMAL_SIZE);
    o.raw(BOLD_OFF);
    for l in wrap(&shop.name, columns) {
        o.line(&l);
    }
    o.raw(ALIGN_LEFT);
    o.rule();
    o.pair("Printer", target);
    o.pair("Columns", &columns.to_string());
    o.pair("Amount", &format_money(125050, &shop.currency));
    o.line(&"0123456789".repeat(columns.div_ceil(10))[..columns]);
    o.rule();
    o.raw(ALIGN_CENTER);
    for l in wrap("If this is cut cleanly, printing works.", columns) {
        o.line(&l);
    }
    o.raw(b"\n\n\n");
    o.raw(FEED_AND_CUT);
    o.bytes
}

/// The end-of-shift Z-report: sales, payments and the cash count.
pub fn render_z_report(shop: &Shop, z: &ShiftSummary, columns: usize, reprint: bool) -> Vec<u8> {
    let mut o = Out { bytes: Vec::with_capacity(1024), width: columns };
    let date = |t: &str| t.get(..16).unwrap_or(t).to_string();
    o.raw(INIT);
    o.raw(CODE_PAGE_437);
    o.raw(ALIGN_CENTER);
    o.raw(BOLD_ON);
    o.raw(DOUBLE_SIZE);
    o.line("Z-REPORT");
    o.raw(NORMAL_SIZE);
    o.raw(BOLD_OFF);
    if reprint {
        o.line("(reprint)");
    }
    for l in wrap(&shop.name, columns) {
        o.line(&l);
    }
    o.raw(ALIGN_LEFT);
    o.rule();
    o.pair("Shift", &format!("#{}", z.shift_id));
    o.pair("Opened", &date(&z.opened_at));
    o.pair("Opened by", &z.opened_by);
    if let Some(closed_at) = &z.closed_at {
        o.pair("Closed", &date(closed_at));
    }
    if let Some(closed_by) = &z.closed_by {
        o.pair("Closed by", closed_by);
    }
    o.rule();

    o.raw(BOLD_ON);
    o.line("SALES");
    o.raw(BOLD_OFF);
    o.pair("Sales", &z.sale_count.to_string());
    o.pair("Subtotal", &format_amount(z.subtotal));
    if z.bill_discounts > 0 {
        o.pair("Bill discounts", &format!("-{}", format_amount(z.bill_discounts)));
    }
    if z.tax > 0 {
        o.pair("Tax", &format_amount(z.tax));
    }
    o.raw(BOLD_ON);
    o.pair("Total sales", &format_money(z.total_sales, &shop.currency));
    o.raw(BOLD_OFF);
    if z.void_count > 0 {
        o.pair("Voided sales", &z.void_count.to_string());
    }
    o.rule();

    o.raw(BOLD_ON);
    o.line("PAYMENTS");
    o.raw(BOLD_OFF);
    o.pair("Cash", &format_amount(z.cash_sales));
    o.pair("Card", &format_amount(z.card_sales));
    if z.credit_sales > 0 {
        o.pair("On account", &format_amount(z.credit_sales));
    }
    o.rule();

    if z.account_cash_received > 0 || z.account_card_received > 0 {
        o.raw(BOLD_ON);
        o.line("PAID ON ACCOUNTS");
        o.raw(BOLD_OFF);
        o.pair("Cash", &format_amount(z.account_cash_received));
        o.pair("Card", &format_amount(z.account_card_received));
        o.rule();
    }

    if z.refund_count > 0 {
        o.raw(BOLD_ON);
        o.line("REFUNDS");
        o.raw(BOLD_OFF);
        o.pair("Refunds", &z.refund_count.to_string());
        o.pair("Cash", &format!("-{}", format_amount(z.cash_refunds)));
        o.pair("Card", &format!("-{}", format_amount(z.card_refunds)));
        if z.credit_refunds > 0 {
            o.pair("Off accounts", &format!("-{}", format_amount(z.credit_refunds)));
        }
        o.rule();
    }

    o.raw(BOLD_ON);
    o.line("CASH DRAWER");
    o.raw(BOLD_OFF);
    o.pair("Opening cash", &format_amount(z.opening_cash));
    o.pair("Cash sales", &format_amount(z.cash_sales));
    if z.account_cash_received > 0 {
        o.pair("Paid on accounts", &format_amount(z.account_cash_received));
    }
    if z.cash_refunds > 0 {
        o.pair("Cash refunds", &format!("-{}", format_amount(z.cash_refunds)));
    }
    o.pair("Expected", &format_amount(z.expected_cash));
    if let (Some(counted), Some(diff)) = (z.counted_cash, z.difference()) {
        o.pair("Counted", &format_amount(counted));
        o.raw(BOLD_ON);
        let label = match diff.signum() {
            1 => "Over",
            -1 => "Short",
            _ => "Difference",
        };
        o.pair(label, &format_amount(diff.abs()));
        o.raw(BOLD_OFF);
    }
    if let Some(note) = z.note.as_deref().filter(|n| !n.trim().is_empty()) {
        o.rule();
        for l in wrap(&format!("Note: {note}"), columns) {
            o.line(&l);
        }
    }
    o.raw(b"\n\n\n");
    o.raw(FEED_AND_CUT);
    o.bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shop() -> Shop {
        Shop {
            name: "Lanka Mini Mart".into(),
            address: "12 Main Street\nKandy".into(),
            phone: "081 222 3333".into(),
            footer: "Thank you! Come again.".into(),
            currency: "Rs".into(),
        }
    }

    fn receipt() -> Receipt {
        Receipt {
            shop: shop(),
            invoice_no: "INV-20261218-0001".into(),
            created_at: "2026-12-18 14:30:12".into(),
            cashier: "Owner".into(),
            items: vec![
                ReceiptItem { name: "Anchor Full Cream Milk Powder 400g Pack".into(), qty: 2, unit_price: 125000, line_discount: 5000 },
                ReceiptItem { name: "Soap".into(), qty: 1, unit_price: 12000, line_discount: 0 },
            ],
            subtotal: 257000,
            bill_discount: 7000,
            tax_total: 0,
            grand_total: 250000,
            payments: vec![
                ReceiptPayment { method: "card".into(), amount: 200000, change_given: 0, reference: Some("7781".into()) },
                ReceiptPayment { method: "cash".into(), amount: 60000, change_given: 10000, reference: None },
            ],
            customer: None,
            banner: None,
        }
    }

    #[test]
    fn account_payment_slip() {
        let slip = AccountPaymentSlip {
            payment_id: 42,
            customer: "Nimal Fernando".into(),
            amount: 150000,
            method: "cash".into(),
            created_at: "2026-12-18 10:15:00".into(),
            cashier: "Kamal".into(),
            balance: 25000,
        };
        for columns in [48, 32] {
            let bytes = render_account_payment(&shop(), &slip, columns, false);
            let t = text(&bytes);
            assert!(t.lines().all(|l| l.len() <= columns));
            for want in ["Lanka Mini Mart", "ACCOUNT PAYMENT", "PAY-00042", "Customer: Nimal Fernando", "Rs 1,500.00", "Rs 250.00"] {
                assert!(t.contains(want), "{want} on {columns}");
            }
            assert!(!t.contains("REPRINT"));
            assert!(bytes.ends_with(FEED_AND_CUT));
        }
        let paid_up = AccountPaymentSlip { balance: 0, ..slip };
        let t = text(&render_account_payment(&shop(), &paid_up, 48, true));
        assert!(t.contains("REPRINT") && t.contains(&two_columns("Balance owed", "Nothing", 48)));
    }

    #[test]
    fn credit_sale_names_the_customer_and_asks_for_a_signature() {
        let mut r = receipt();
        r.payments = vec![
            ReceiptPayment { method: "cash".into(), amount: 50000, change_given: 0, reference: None },
            ReceiptPayment { method: "credit".into(), amount: 200000, change_given: 0, reference: None },
        ];
        r.customer = Some("Nimal Fernando".into());
        for columns in [48, 32] {
            let t = text(&render(&r, columns));
            assert!(t.lines().all(|l| l.len() <= columns));
            assert!(t.contains(&two_columns("On credit", "2,000.00", columns)));
            assert!(t.contains("Customer: Nimal Fernando") && t.contains("Signature:"));
        }
        assert!(!text(&render(&receipt(), 48)).contains("Customer:"));
    }

    /// The printable text, with ESC/POS commands removed.
    fn text(bytes: &[u8]) -> String {
        let mut out = Vec::new();
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                0x1B => i += match bytes.get(i + 1) { Some(0x40) => 2, Some(0x70) => 5, _ => 3 },
                0x1D => i += match bytes.get(i + 1) { Some(0x56) => 4, _ => 3 },
                b => {
                    out.push(b);
                    i += 1;
                }
            }
        }
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn receipt_has_everything_and_fits_the_paper() {
        for columns in [48, 32] {
            let bytes = render(&receipt(), columns);
            let t = text(&bytes);
            for needle in [
                "Lanka Mini Mart", "12 Main Street", "Kandy", "Tel: 081 222 3333", "INV-20261218-0001",
                "2026-12-18 14:30", "Owner", "2 x 1,250.00", "2,500.00", "-50.00", "Soap", "Subtotal",
                "2,570.00", "Bill discount", "-70.00", "TOTAL", "Rs 2,500.00", "3 items", "Card (7781)",
                "2,000.00", "Cash", "600.00", "Change", "100.00", "Thank you! Come again.",
            ] {
                assert!(t.contains(needle), "{columns} columns: missing {needle:?} in\n{t}");
            }
            for line in t.lines() {
                assert!(line.len() <= columns, "{columns} columns: line too long: {line:?}");
            }
            assert!(!t.contains("Tax"), "no tax line when tax is 0");
            assert!(bytes.starts_with(INIT));
            assert!(bytes.ends_with(FEED_AND_CUT));
            assert!(!bytes.windows(DRAWER_KICK.len()).any(|w| w == DRAWER_KICK));
        }
    }

    #[test]
    fn right_column_lines_up() {
        let t = text(&render(&receipt(), 48));
        let line = t.lines().find(|l| l.starts_with("Subtotal")).unwrap();
        assert_eq!(line.len(), 48);
        assert!(line.ends_with("2,570.00"));
    }

    #[test]
    fn banner_and_tax_are_printed_when_present() {
        let mut r = receipt();
        r.banner = Some("REPRINT".into());
        r.tax_total = 1800;
        let t = text(&render(&r, 48));
        assert!(t.starts_with("REPRINT"));
        assert!(t.contains("Tax"));
    }

    #[test]
    fn wraps_and_cleans_text() {
        assert_eq!(wrap("Anchor Full Cream Milk Powder", 12), vec!["Anchor Full", "Cream Milk", "Powder"]);
        assert_eq!(wrap("ABCDEFGHIJKLMNOP", 6), vec!["ABCDEF", "GHIJKL", "MNOP"]);
        assert_eq!(wrap("Kiri — ශ්‍රී", 20), vec!["Kiri - ?????"]);
        assert!(wrap("   ", 10).is_empty());
    }

    #[test]
    fn two_columns_cuts_long_left_text() {
        let line = two_columns("A very long product description here", "1,250.00", 20);
        assert_eq!(line.len(), 20);
        assert!(line.ends_with(" 1,250.00"));
    }

    #[test]
    fn paper_widths() {
        assert_eq!(columns_for(80), 48);
        assert_eq!(columns_for(58), 32);
    }

    #[test]
    fn test_page_fits_and_cuts() {
        let bytes = render_test_page(&shop(), 32, "/dev/usb/lp0");
        let t = text(&bytes);
        assert!(t.contains("TEST PRINT") && t.contains("/dev/usb/lp0") && t.contains("Rs 1,250.50"));
        assert!(t.lines().all(|l| l.len() <= 32));
        assert!(bytes.ends_with(FEED_AND_CUT));
    }

    fn z_summary() -> ShiftSummary {
        ShiftSummary {
            shift_id: 7,
            opened_by: "Kamal".into(),
            opened_at: "2026-12-18 08:00:12".into(),
            closed_by: Some("Anne Perera".into()),
            closed_at: Some("2026-12-18 20:05:40".into()),
            opening_cash: 500000,
            sale_count: 42,
            void_count: 1,
            subtotal: 1250000,
            bill_discounts: 5000,
            tax: 0,
            total_sales: 1245000,
            cash_sales: 845000,
            card_sales: 400000,
            refund_count: 0,
            credit_sales: 0,
            cash_refunds: 0,
            card_refunds: 0,
            credit_refunds: 0,
            account_cash_received: 0,
            account_card_received: 0,
            expected_cash: 1345000,
            counted_cash: Some(1344000),
            note: Some("One Rs 1,000 note missing".into()),
        }
    }

    #[test]
    fn z_report_shows_expected_vs_counted() {
        for columns in [48, 32] {
            let bytes = render_z_report(&shop(), &z_summary(), columns, false);
            let t = text(&bytes);
            assert!(t.lines().all(|l| l.len() <= columns), "fits {columns}");
            for want in ["Z-REPORT", "#7", "2026-12-18 08:00", "Anne Perera", "Voided sales", "Rs 12,450.00"] {
                assert!(t.contains(want), "{want} on {columns}");
            }
            assert!(t.contains(&two_columns("Expected", "13,450.00", columns)));
            assert!(t.contains(&two_columns("Counted", "13,440.00", columns)));
            assert!(t.contains(&two_columns("Short", "10.00", columns)));
            assert!(!t.contains("(reprint)"));
            assert!(bytes.ends_with(FEED_AND_CUT));
        }

        let mut over = z_summary();
        over.counted_cash = Some(1346000);
        assert!(text(&render_z_report(&shop(), &over, 48, true)).contains(&two_columns("Over", "10.00", 48)));
        over.counted_cash = Some(1345000);
        let t = text(&render_z_report(&shop(), &over, 48, true));
        assert!(t.contains(&two_columns("Difference", "0.00", 48)) && t.contains("(reprint)"));
        assert!(!t.contains("REFUNDS"));

        let mut refunds = z_summary();
        refunds.refund_count = 2;
        refunds.cash_refunds = 15000;
        refunds.card_refunds = 5000;
        let t = text(&render_z_report(&shop(), &refunds, 48, false));
        assert!(t.contains("REFUNDS") && t.contains(&two_columns("Cash refunds", "-150.00", 48)));
        assert!(!t.contains("On account") && !t.contains("PAID ON ACCOUNTS"));

        let mut credit = z_summary();
        credit.credit_sales = 120000;
        credit.account_cash_received = 30000;
        credit.refund_count = 1;
        credit.credit_refunds = 2500;
        let t = text(&render_z_report(&shop(), &credit, 32, false));
        assert!(t.lines().all(|l| l.len() <= 32));
        assert!(t.contains(&two_columns("On account", "1,200.00", 32)));
        assert!(t.contains("PAID ON ACCOUNTS") && t.contains(&two_columns("Paid on accounts", "300.00", 32)));
        assert!(t.contains(&two_columns("Off accounts", "-25.00", 32)));
    }
}
