-- Phase 2: selling before logins exist, and bills put on hold.

-- Sales need a user (sales.user_id is NOT NULL), but PIN login arrives in Phase 4.
-- This placeholder admin cannot log in: '!' is never a valid PIN hash.
-- Phase 4's first-run screen turns it into the real admin by setting a name and PIN.
INSERT INTO users (name, username, pin_hash, role)
SELECT 'Owner', 'owner', '!', 'admin'
WHERE NOT EXISTS (SELECT 1 FROM users);

-- Bills put on hold. Kept out of `sales` so they use no invoice number and never
-- appear in reports. `cart_json` is the cart as the Sales page holds it.
CREATE TABLE held_bills (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    label       TEXT    NOT NULL,
    cart_json   TEXT    NOT NULL,
    item_count  INTEGER NOT NULL,
    total       INTEGER NOT NULL,              -- cents, for the recall list
    user_id     INTEGER REFERENCES users(id),
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX idx_sale_items_product ON sale_items(product_id);
CREATE INDEX idx_payments_sale ON payments(sale_id);
