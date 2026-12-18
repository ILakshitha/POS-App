# Retail POS Desktop App — Implementation Plan

_2026-11-24_

## Overview

The goal is an offline-first retail POS that a friend's shop can use for daily sales in about 10 weeks of part-time work. It is built on Kali Linux and installed on the shop's PC.

**Users:** the shop owner (admin) and cashiers.

**MVP scope (in):**

- Products and categories with barcodes, prices and stock
- Fast sales screen: scan or search, cart, discounts, cash and card payment, change
- 80 mm thermal receipt printing, with paper cut and cash drawer kick
- Refunds and voids with stock returned
- PIN login with admin and cashier roles
- Daily sales, best sellers, low-stock report and end-of-day cash close
- Local backup

**Out of MVP (later):** cloud sync, multiple branches, customer loyalty, supplier purchase orders, Sinhala or Tamil receipts.

## Tech stack and architecture

The UI runs in React and calls Rust commands for printing, backups and anything else that touches the OS. All data lives in one local SQLite file.

| Layer | Choice | Why |
| --- | --- | --- |
| Desktop shell | Tauri 2 | Small installer, native speed |
| UI | React + TypeScript + Vite | Matches existing web skills |
| Styling | Tailwind CSS + shadcn/ui | Modern, touch-friendly components |
| State | Zustand (cart), TanStack Query (data) | Simple, with little boilerplate |
| Database | SQLite via tauri-plugin-sql | Offline, a single file, easy to back up |
| Printing | Rust `printer.rs` (ESC/POS) | Direct printer access |
| Builds | GitHub Actions + tauri-action | Windows installer built from Linux |

**Rules:**

- Money is stored as integer cents and only formatted for display.
- A completed sale is saved in one database transaction: sale, items, payments and stock movements together.
- Business logic (totals, discounts, tax, change) lives in pure TypeScript functions in `src/lib/` and has unit tests.
- Products are never hard-deleted. They are marked inactive so old receipts stay valid.

**Folder layout:**

```
pos-app/
  src/
    pages/        Sales, Products, Reports, Settings, Login, Shift
    components/   ProductGrid, Cart, PaymentDialog, NumPad
    lib/          money.ts, cart.ts, db.ts, invoice.ts
    stores/       cartStore.ts, authStore.ts
  src-tauri/
    src/          main.rs, printer.rs, backup.rs
    migrations/   001_schema.sql
  .github/workflows/build.yml
```

## Phases

Each phase ends with something that runs. Work through the phases in order and tick tasks off as you go.

### Phase 0: Setup (week 1)

- [ ] Install the WebKit, libsoup and JavaScriptCore dev packages, then confirm with `pkg-config`
- [ ] Move the project to `~/pos-app` and get `npm run tauri dev` showing a window
- [x] Add Tailwind, shadcn/ui, React Router and Zustand
- [x] Add tauri-plugin-sql and load `schema.sql` as migration 001
- [ ] Create a GitHub repo and push the first commit

**Done when:** the app opens and the database tables exist.

### Phase 1: Products (weeks 2–3)

- [x] `money.ts`: convert cents to and from text like "Rs 1,250.00", with tests
- [x] Categories: add, edit, delete
- [x] Products list with search by name or barcode, and filter by category
- [x] Add and edit form: barcode, name, category, cost, price, stock, low-stock level
- [x] Stock adjustment dialog that writes to `stock_movements`
- [x] CSV import for the shop's existing product list

**Done when:** the shop's products are in the app.

### Phase 2: Sales screen (weeks 3–5)

- [x] Layout: product grid and search on the left, cart on the right, a large Pay button
- [x] Barcode scanner input: fast keystrokes ending in Enter add the product to the cart
- [x] Cart: change quantity, remove a line, line discount, bill discount
- [x] Payment dialog: cash with a number pad and change shown, card with a reference, split payment
- [x] Save the sale in one transaction and generate the invoice number (`INV-YYYYMMDD-0001`)
- [x] Hold and recall a bill
- [x] Keyboard shortcuts: F2 search, F12 pay, Esc clear

**Done when:** a full sale saves correctly and stock goes down.

### Phase 3: Receipt printing (week 6)

- [ ] Find out the printer's model and connection (USB or LAN)
- [x] `printer.rs` Tauri command: build ESC/POS bytes for header, items, totals, footer, cut
- [x] Linux: write to `/dev/usb/lp0` for testing. Windows: raw print through the spooler by printer name. LAN: TCP to port 9100.
- [x] Cash drawer kick on cash payments
- [x] Settings page: shop name, address, footer, printer choice, test print button
- [x] Reprint the last receipt

**Done when:** a sale prints a clean 80 mm receipt and opens the drawer.

### Phase 4: Users and shifts (week 7)

- [x] PIN login screen, with PINs hashed in Rust (argon2)
- [x] Role checks: cashiers cannot edit prices, void sales or see cost and profit
- [x] Open shift with an opening cash amount
- [x] Close shift: expected vs counted cash, with a printed Z-report

**Done when:** every sale is linked to a user and a shift.

### Phase 5: Refunds and reports (week 8)

- [x] Sales history with search by invoice number or date
- [x] Void a sale (admin only), with stock returned
- [x] Refund some or all items
- [x] Reports: sales by day, best sellers, low stock, profit (admin only)
- [x] Export reports to CSV

**Done when:** the owner can see today's totals and what to reorder.

### Phase 6: Packaging and safety (week 9)

- [x] Automatic daily backup of the database file, keeping the last 30 copies
- [x] Manual backup and restore from the Settings page
- [x] App icon, name and version in `tauri.conf.json`
- [x] GitHub Actions workflow that builds the Windows `.exe` (NSIS) installer (not run yet: needs a GitHub repo)
- [ ] Tauri updater so new versions install themselves (code is in; needs a signing key and the repo URL, see `RELEASING.md`)

**Done when:** an installer from GitHub installs and runs on a Windows PC.

### Phase 7: Pilot in the shop (week 10)

- [ ] Install on the shop PC, connect the printer and scanner
- [ ] Import products and set up users
- [ ] Run it next to the old method for 1 week and compare daily totals
- [ ] Note every complaint and fix the top issues

**Done when:** the shop uses it alone for a full week.

### Phase 8: Analytics and value features (weeks 11–14, after the MVP)

This phase turns the POS from a record of sales into a tool that tells the owner what to reorder, what to drop and where money leaks. Build the items in this order.

**Analytics:**

- [x] Today dashboard: sales, profit, number of bills and average bill value, compared with the same weekday last week
- [ ] Busiest hours by day of the week
- [x] Smart reorder list: days of stock left from actual sales speed, with a suggested order quantity grouped by supplier
- [x] Product performance: ABC analysis (top products by profit), dead stock (no sales in 30, 60 or 90 days, with the money tied up) and profit margin per product
- [ ] Basket insights: items per bill over time, and products frequently bought together
- [ ] Cashier control: cash difference per shift, plus voids, refunds and discounts per cashier, with a warning when they repeat
- [ ] Trends: weekly and monthly sales, growth compared with last month, and each category's share

**Value features:**

- [x] Credit book: customer accounts, credit sales, balances and payment reminders (reminders are a message to copy; sending by SMS comes with the SMS item below)
- [ ] Daily summary to the owner's phone at closing time: total, profit and low stock
- [ ] Digital receipts by SMS or WhatsApp, which also collect customer phone numbers
- [ ] Loyalty points for customers with saved phone numbers
- [ ] Price change history for cost and selling prices
- [ ] Supplier and purchase tracking: stock received and amounts owed
- [ ] Expiry date alerts for food and medicine

**Build first:** today dashboard, smart reorder list, dead stock and profit by product, and the credit book.

**Done when:** the owner opens the dashboard each morning and uses the reorder list to order stock.

## Timeline

The MVP reaches the shop in week 10.

| Phase | Weeks |
| --- | --- |
| 0 · Setup | 1 |
| 1 · Products | 2–3 |
| 2 · Sales screen | 3–5 |
| 3 · Receipt printing | 6 |
| 4 · Users and shifts | 7 |
| 5 · Refunds and reports | 8 |
| 6 · Packaging and backup | 9 |
| 7 · Pilot in the shop | 10 |
| 8 · Analytics and value features (after MVP) | 11–14 |

Products and the sales screen overlap in week 3. Analytics (Phase 8) follows in weeks 11–14, once the shop is using the MVP. Test printing on the real shop PC in week 6 so hardware problems surface early.

## Testing and go-live checklist

The totals must be right to the cent and the app must never lose a sale.

- [ ] Unit tests (Vitest) for `money.ts` and `cart.ts`: discounts, tax, rounding, change, split payment
- [ ] A sale of 50 items saves and prints in under 2 seconds
- [ ] Pull the power mid-sale: the sale is either fully saved or not saved at all
- [ ] A void and a refund both return stock correctly
- [ ] A cashier login cannot reach admin pages
- [ ] Restoring yesterday's backup works on a clean install
- [ ] Works at 1366×768 and with touch only
- [ ] The day's report total matches the sum of printed receipts
- [ ] The owner has signed off after the 1-week pilot

## Risks and open questions

| Risk | Fallback |
| --- | --- |
| The printer has no Windows driver, or uses an odd command set | Use the generic ESC/POS raw driver, or switch to a LAN connection on port 9100 |
| The shop PC is old or low on RAM | Tauri uses the system WebView and stays light. Test on the real PC in week 6, not week 10. |
| Data loss from disk failure | Daily backups, plus a copy to a USB stick or the cloud |
| Scope creep (loyalty, suppliers, multiple branches) | Keep a "later" list. Ship the MVP first. |
| Building Windows installers from Kali | GitHub Actions builds them on Windows runners |

**Open questions:**

- [ ] What is the printer's brand, model and connection (USB or LAN)?
- [ ] Does the shop PC run Windows, and which version?
- [ ] Does the shop charge VAT, and must receipts show a tax number?
- [ ] How many products, and are they in an Excel or CSV file already?
- [ ] Is there a barcode scanner, or will one be bought?
