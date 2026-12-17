-- Phase 5: voids, refunds and profit reports.

-- Cost price at the time of sale, for profit reports. NULL for sales made before
-- this column existed: reports fall back to the product's current cost.
ALTER TABLE sale_items ADD COLUMN unit_cost INTEGER;

-- Who voided a sale, when and why (sales.status becomes 'voided').
ALTER TABLE sales ADD COLUMN voided_at TEXT;
ALTER TABLE sales ADD COLUMN voided_by INTEGER REFERENCES users(id);
ALTER TABLE sales ADD COLUMN void_reason TEXT;

-- Money given back for some or all of a sale's items. Stock goes back through
-- stock_movements (reason 'return'). When every item is refunded the sale's
-- status becomes 'refunded'.
CREATE TABLE refunds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id     INTEGER NOT NULL REFERENCES sales(id),
    user_id     INTEGER NOT NULL REFERENCES users(id),
    shift_id    INTEGER NOT NULL REFERENCES shifts(id),   -- the shift the money left
    method      TEXT    NOT NULL CHECK (method IN ('cash', 'card')),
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
