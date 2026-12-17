# POS App — Instructions for Claude Code

Offline-first retail POS desktop app for a small shop. The full plan is in `PLAN.md`; the database schema is in `src-tauri/migrations/001_schema.sql`.

## Stack
- Tauri 2 (Rust backend) + React + TypeScript + Vite
- Tailwind CSS + shadcn/ui
- Zustand for cart/auth state, TanStack Query for data
- SQLite via tauri-plugin-sql
- Vitest for unit tests

## Dev machine
- Kali Linux. Use `apt` for system packages and never run npm or the app as root.
- Run: `npm run tauri dev`. Test: `npx vitest run`. Rust checks: `cd src-tauri && cargo check`.
- Windows installers are built by GitHub Actions (`tauri-action`), not locally.

## Rules (must follow)
- Money is ALWAYS an integer in cents. Never use floats for money. Format only for display via `src/lib/money.ts` (e.g. "Rs 1,250.00").
- A completed sale is saved in ONE database transaction: `sales`, `sale_items`, `payments`, `stock_movements`, and the `products.stock_qty` update together.
- Every stock change writes a row to `stock_movements`.
- Never hard-delete products; set `is_active = 0`.
- `sale_items` stores a snapshot of product name and price at sale time.
- Business logic (cart totals, discounts, tax, change) lives in pure functions in `src/lib/` with unit tests. No business logic inside React components.
- Anything touching the OS (printing, backups, file access, PIN hashing) is a Rust Tauri command in `src-tauri/src/`.
- PINs are hashed with argon2 in Rust; never stored or logged in plain text.
- Cashier role must not be able to edit prices, void sales, or see cost/profit. Enforce in both UI and commands.
- UI must work at 1366×768 and with touch: large buttons, no hover-only actions.

## Printing
- 80 mm thermal printer, ESC/POS commands built in `src-tauri/src/printer.rs`.
- Linux testing: write bytes to `/dev/usb/lp0`. Windows: raw print via the spooler by printer name. LAN: TCP to port 9100.
- Paper cut and cash drawer kick are ESC/POS commands at the end of the receipt.

## Folder layout
```
src/pages/        Sales, Products, Reports, Settings, Login, Shift
src/components/   ProductGrid, Cart, PaymentDialog, NumPad
src/lib/          money.ts, cart.ts, db.ts, invoice.ts
src/stores/       cartStore.ts, authStore.ts
src-tauri/src/    main.rs, printer.rs, backup.rs
src-tauri/migrations/  001_schema.sql
```

## How to work
- Work one phase from `PLAN.md` at a time; tick off its checkboxes when a task is done.
- Write or update tests for any change to `src/lib/`.
- Run tests and `cargo check` before saying a task is finished.
- Keep commits small, one task per commit.
