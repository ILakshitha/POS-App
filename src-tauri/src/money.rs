//! Formatting cents for printed receipts. Mirrors `formatAmount` in src/lib/money.ts.

/// 125000 -> "1,250.00". Negative: "-1,250.00".
pub fn format_amount(cents: i64) -> String {
    let negative = cents < 0;
    let abs = cents.unsigned_abs();
    let whole = (abs / 100).to_string();
    let mut grouped = String::with_capacity(whole.len() + whole.len() / 3);
    for (i, ch) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    format!("{}{}.{:02}", if negative { "-" } else { "" }, grouped, abs % 100)
}

/// 125000, "Rs" -> "Rs 1,250.00". Negative: "-Rs 1,250.00".
pub fn format_money(cents: i64, currency: &str) -> String {
    let amount = format_amount(cents);
    match amount.strip_prefix('-') {
        Some(rest) => format!("-{currency} {rest}"),
        None => format!("{currency} {amount}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_money_ts() {
        // Same cases as money.test.ts.
        for (cents, text) in [
            (0, "Rs 0.00"),
            (5, "Rs 0.05"),
            (50, "Rs 0.50"),
            (100, "Rs 1.00"),
            (15050, "Rs 150.50"),
            (99999, "Rs 999.99"),
            (100000, "Rs 1,000.00"),
            (125000, "Rs 1,250.00"),
            (123456789, "Rs 1,234,567.89"),
            (-125000, "-Rs 1,250.00"),
            (-5, "-Rs 0.05"),
        ] {
            assert_eq!(format_money(cents, "Rs"), text);
        }
        assert_eq!(format_amount(-125000), "-1,250.00");
    }
}
