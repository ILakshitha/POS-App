-- Phase 3: receipt printing settings.
INSERT OR IGNORE INTO settings (key, value) VALUES
    ('cash_drawer_kick', '1'),   -- '1': open the drawer when a sale is paid (partly) in cash
    ('auto_print',       '1');   -- '1': print the receipt as soon as a sale is complete
