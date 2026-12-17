-- Phase 4: logins and shifts.

-- Who closed the shift (shifts.user_id is who opened it).
ALTER TABLE shifts ADD COLUMN closed_by INTEGER REFERENCES users(id);

-- One till: at most one shift is open at a time.
CREATE UNIQUE INDEX idx_one_open_shift ON shifts ((closed_at IS NULL)) WHERE closed_at IS NULL;
