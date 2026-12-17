-- Retail POS database schema (SQLite)
-- Money is stored as INTEGER cents (e.g. Rs 150.50 = 15050) to avoid float errors.
-- Times are stored as ISO-8601 text in local time, e.g. '2026-11-24 14:30:00'.

PRAGMA foreign_keys = ON;

-- ---------- Users ----------
CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    username      TEXT    NOT NULL UNIQUE,
    pin_hash      TEXT    NOT NULL,              -- hash the PIN (argon2/bcrypt), never store plain
    role          TEXT    NOT NULL CHECK (role IN ('admin', 'cashier')),
    is_active     INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ---------- Catalogue ----------
CREATE TABLE categories (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL UNIQUE
);

CREATE TABLE products (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    barcode       TEXT    UNIQUE,                -- NULL allowed for items without barcodes
    sku           TEXT    UNIQUE,
    name          TEXT    NOT NULL,
    category_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    cost_price    INTEGER NOT NULL DEFAULT 0,    -- cents
    sell_price    INTEGER NOT NULL,              -- cents
    stock_qty     INTEGER NOT NULL DEFAULT 0,    -- current stock (kept in sync with stock_movements)
    low_stock_at  INTEGER NOT NULL DEFAULT 5,    -- alert threshold
    unit          TEXT    NOT NULL DEFAULT 'pcs',
    image_path    TEXT,
    is_active     INTEGER NOT NULL DEFAULT 1,    -- soft delete: never hard-delete sold products
    created_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_products_name ON products(name);

-- ---------- Customers (optional, for credit / loyalty later) ----------
CREATE TABLE customers (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    phone         TEXT    UNIQUE,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ---------- End-of-day cash closing ----------
CREATE TABLE shifts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    opened_at       TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    closed_at       TEXT,
    opening_cash    INTEGER NOT NULL DEFAULT 0,
    expected_cash   INTEGER,                     -- opening + cash sales - cash refunds
    counted_cash    INTEGER,                     -- what the cashier actually counted
    note            TEXT
);

-- ---------- Sales ----------
CREATE TABLE sales (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_no      TEXT    NOT NULL UNIQUE,     -- e.g. 'INV-20261124-0001'
    user_id         INTEGER NOT NULL REFERENCES users(id),
    customer_id     INTEGER REFERENCES customers(id),
    shift_id        INTEGER REFERENCES shifts(id),  -- NULL until shifts are enforced (Phase 4)
    subtotal        INTEGER NOT NULL,            -- sum of line totals, cents
    discount_total  INTEGER NOT NULL DEFAULT 0,  -- bill-level discount, cents
    tax_total       INTEGER NOT NULL DEFAULT 0,
    grand_total     INTEGER NOT NULL,
    status          TEXT    NOT NULL DEFAULT 'completed'
                    CHECK (status IN ('completed', 'voided', 'refunded', 'held')),
    note            TEXT,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_sales_created ON sales(created_at);
CREATE INDEX idx_sales_shift ON sales(shift_id);

CREATE TABLE sale_items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id         INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id      INTEGER NOT NULL REFERENCES products(id),
    product_name    TEXT    NOT NULL,            -- snapshot: receipt stays correct if product is renamed
    unit_price      INTEGER NOT NULL,            -- snapshot of price at time of sale
    qty             INTEGER NOT NULL CHECK (qty > 0),
    line_discount   INTEGER NOT NULL DEFAULT 0,
    line_total      INTEGER NOT NULL             -- unit_price * qty - line_discount
);
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);

CREATE TABLE payments (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id         INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    method          TEXT    NOT NULL CHECK (method IN ('cash', 'card', 'bank_transfer', 'credit')),
    amount          INTEGER NOT NULL,            -- amount tendered via this method
    change_given    INTEGER NOT NULL DEFAULT 0,  -- for cash
    reference       TEXT,                        -- card slip / transfer ref
    created_at      TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ---------- Stock ----------
-- Every stock change is logged; products.stock_qty is the running total.
CREATE TABLE stock_movements (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id      INTEGER NOT NULL REFERENCES products(id),
    change_qty      INTEGER NOT NULL,            -- +10 for purchase, -2 for sale
    reason          TEXT    NOT NULL
                    CHECK (reason IN ('sale', 'purchase', 'return', 'adjustment', 'damage', 'void')),
    ref_sale_id     INTEGER REFERENCES sales(id),
    user_id         INTEGER REFERENCES users(id),
    note            TEXT,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX idx_stock_product ON stock_movements(product_id);

-- ---------- Settings (shop name, receipt header/footer, printer, tax rate) ----------
CREATE TABLE settings (
    key             TEXT PRIMARY KEY,
    value           TEXT NOT NULL
);

INSERT INTO settings (key, value) VALUES
    ('shop_name',       'My Shop'),
    ('shop_address',    ''),
    ('shop_phone',      ''),
    ('receipt_footer',  'Thank you! Come again.'),
    ('currency',        'Rs'),
    ('tax_rate_bp',     '0'),       -- tax in basis points: 1800 = 18%
    ('printer_type',    'usb'),     -- 'usb' | 'network'
    ('printer_address', ''),        -- printer name (usb) or IP:port (network, usually :9100)
    ('paper_width_mm',  '80');
