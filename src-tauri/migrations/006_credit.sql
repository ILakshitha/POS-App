-- Phase 8: suppliers for the reorder list, and the credit book.

-- Who a product is bought from, to group the reorder list. Free text.
ALTER TABLE products ADD COLUMN supplier TEXT;

-- Customer accounts. Customers are never deleted (their sales point at them).
ALTER TABLE customers ADD COLUMN note TEXT;
ALTER TABLE customers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_sales_customer ON sales(customer_id);

-- Money a customer pays back on their account. Cash goes into the drawer of the
-- shift it was taken in, so it counts in that shift's expected cash.
CREATE TABLE credit_payments (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id  INTEGER NOT NULL REFERENCES customers(id),
    user_id      INTEGER NOT NULL REFERENCES users(id),
    shift_id     INTEGER NOT NULL REFERENCES shifts(id),
    method       TEXT    NOT NULL CHECK (method IN ('cash', 'card')),
    amount       INTEGER NOT NULL CHECK (amount > 0),       -- cents
    note         TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_credit_payments_customer ON credit_payments(customer_id);
CREATE INDEX idx_credit_payments_shift ON credit_payments(shift_id);

-- A refund of a credit sale can go back onto the customer's account ('credit')
-- instead of out of the drawer. SQLite cannot change a CHECK, so the refund
-- tables are rebuilt. refund_items is copied too: it is deleted with its refund
-- (ON DELETE CASCADE), so it must be dropped first.
CREATE TEMP TABLE refunds_copy AS SELECT * FROM refunds;
CREATE TEMP TABLE refund_items_copy AS SELECT * FROM refund_items;
DROP TABLE refund_items;
DROP TABLE refunds;

CREATE TABLE refunds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id     INTEGER NOT NULL REFERENCES sales(id),
    user_id     INTEGER NOT NULL REFERENCES users(id),
    shift_id    INTEGER NOT NULL REFERENCES shifts(id),   -- the shift the money left
    method      TEXT    NOT NULL CHECK (method IN ('cash', 'card', 'credit')),
    amount      INTEGER NOT NULL CHECK (amount >= 0),      -- cents given back, tax included
    tax_amount  INTEGER NOT NULL DEFAULT 0,                -- the tax part of `amount`
    reason      TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_refunds_sale ON refunds(sale_id);
CREATE INDEX idx_refunds_shift ON refunds(shift_id);
CREATE INDEX idx_refunds_created ON refunds(created_at);

CREATE TABLE refund_items (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    refund_id     INTEGER NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
    sale_item_id  INTEGER NOT NULL REFERENCES sale_items(id),
    qty           INTEGER NOT NULL CHECK (qty > 0),
    amount        INTEGER NOT NULL                          -- this item's share of the refund
);
CREATE INDEX idx_refund_items_refund ON refund_items(refund_id);
CREATE INDEX idx_refund_items_sale_item ON refund_items(sale_item_id);

INSERT INTO refunds (id, sale_id, user_id, shift_id, method, amount, tax_amount, reason, created_at)
    SELECT id, sale_id, user_id, shift_id, method, amount, tax_amount, reason, created_at FROM refunds_copy;
INSERT INTO refund_items (id, refund_id, sale_item_id, qty, amount)
    SELECT id, refund_id, sale_item_id, qty, amount FROM refund_items_copy;
DROP TABLE refunds_copy;
DROP TABLE refund_items_copy;

-- Days after which an unpaid credit sale shows a payment reminder.
INSERT OR IGNORE INTO settings (key, value) VALUES ('credit_reminder_days', '30');
