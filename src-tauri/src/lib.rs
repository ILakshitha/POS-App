mod auth;
mod backup;
mod credit;
mod db;
mod money;
mod printer;
mod receipt;
mod refunds;
mod reports;
mod sales;
mod shift;
mod stock;

use tauri_plugin_sql::{Migration, MigrationKind};

/// Must match `DB_URL` in `src/lib/db.ts`.
pub(crate) const DB_URL: &str = "sqlite:pos.db";

/// Database migrations, in order. Never edit one that has already run on a real
/// database (its checksum is stored): add a new one instead.
pub(crate) const MIGRATIONS: &[(i64, &str, &str)] = &[
    (1, "schema", include_str!("../migrations/001_schema.sql")),
    (2, "sales", include_str!("../migrations/002_sales.sql")),
    (3, "printing", include_str!("../migrations/003_printing.sql")),
    (4, "shifts", include_str!("../migrations/004_shifts.sql")),
    (5, "refunds", include_str!("../migrations/005_refunds.sql")),
    (6, "credit", include_str!("../migrations/006_credit.sql")),
];

fn migrations() -> Vec<Migration> {
    MIGRATIONS
        .iter()
        .map(|&(version, description, sql)| Migration {
            version,
            description,
            sql,
            kind: MigrationKind::Up,
        })
        .collect()
}

/// An in-memory database with every migration applied, for tests.
#[cfg(test)]
pub(crate) async fn test_db() -> sqlx::Pool<sqlx::Sqlite> {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    for (_, _, sql) in MIGRATIONS {
        sqlx::raw_sql(*sql).execute(&pool).await.unwrap();
    }
    pool
}

/// `test_db` with shift 1 open for user 1 (the placeholder owner), so sales can be saved.
#[cfg(test)]
pub(crate) async fn test_db_with_shift() -> sqlx::Pool<sqlx::Sqlite> {
    let pool = test_db().await;
    sqlx::query("INSERT INTO shifts (id, user_id) VALUES (1, 1)").execute(&pool).await.unwrap();
    pool
}

/// True when the release signing key and an update address are in tauri.conf.json.
fn updater_configured(config: &tauri::Config) -> bool {
    let Some(updater) = config.plugins.0.get("updater") else { return false };
    let has_key = updater.get("pubkey").and_then(|k| k.as_str()).is_some_and(|k| !k.trim().is_empty());
    let has_endpoint = updater.get("endpoints").and_then(|e| e.as_array()).is_some_and(|e| !e.is_empty());
    has_key && has_endpoint
}

/// Whether "Check for updates" can work in this build.
#[tauri::command]
fn updates_enabled(app: tauri::AppHandle) -> bool {
    cfg!(desktop) && updater_configured(app.config())
}

#[cfg(test)]
mod migration_tests {
    use super::MIGRATIONS;

    /// Migration 6 rebuilds the refund tables: existing refunds must survive it.
    #[test]
    fn credit_migration_keeps_refunds() {
        tauri::async_runtime::block_on(async {
            let db = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
            for (version, _, sql) in MIGRATIONS {
                if *version < 6 {
                    sqlx::raw_sql(*sql).execute(&db).await.unwrap();
                }
            }
            sqlx::raw_sql(
                "INSERT INTO shifts (id, user_id) VALUES (1, 1);
                 INSERT INTO products (id, name, sell_price) VALUES (1, 'Tea', 250);
                 INSERT INTO sales (id, invoice_no, user_id, shift_id, subtotal, grand_total) VALUES (1, 'INV-1', 1, 1, 500, 500);
                 INSERT INTO sale_items (id, sale_id, product_id, product_name, unit_price, qty, line_total) VALUES (1, 1, 1, 'Tea', 250, 2, 500);
                 INSERT INTO refunds (id, sale_id, user_id, shift_id, method, amount, reason) VALUES (7, 1, 1, 1, 'cash', 250, 'broken');
                 INSERT INTO refund_items (id, refund_id, sale_item_id, qty, amount) VALUES (9, 7, 1, 1, 250);",
            )
            .execute(&db)
            .await
            .unwrap();

            sqlx::raw_sql(MIGRATIONS[5].2).execute(&db).await.unwrap();

            let refund: (i64, String, i64, String) =
                sqlx::query_as("SELECT id, method, amount, reason FROM refunds").fetch_one(&db).await.unwrap();
            assert_eq!(refund, (7, "cash".into(), 250, "broken".into()));
            let item: (i64, i64, i64) = sqlx::query_as("SELECT id, refund_id, qty FROM refund_items").fetch_one(&db).await.unwrap();
            assert_eq!(item, (9, 7, 1));
            // New refunds get new ids, and may now go back onto an account.
            let id = sqlx::query("INSERT INTO refunds (sale_id, user_id, shift_id, method, amount) VALUES (1, 1, 1, 'credit', 250)")
                .execute(&db)
                .await
                .unwrap()
                .last_insert_rowid();
            assert_eq!(id, 8);
            let fk: Vec<(String,)> = sqlx::query_as("SELECT \"table\" FROM pragma_foreign_key_check").fetch_all(&db).await.unwrap();
            assert!(fk.is_empty(), "{fk:?}");
        });
    }
}

#[cfg(test)]
mod updater_tests {
    use super::updater_configured;

    fn config(plugins: serde_json::Value) -> tauri::Config {
        let mut c: tauri::Config = serde_json::from_value(serde_json::json!({ "identifier": "com.example.test" })).unwrap();
        c.plugins = serde_json::from_value(plugins).unwrap();
        c
    }

    #[test]
    fn updater_needs_a_key_and_an_endpoint() {
        assert!(!updater_configured(&config(serde_json::json!({}))));
        assert!(!updater_configured(&config(serde_json::json!({ "updater": { "pubkey": "", "endpoints": ["https://x/latest.json"] } }))));
        assert!(!updater_configured(&config(serde_json::json!({ "updater": { "pubkey": "KEY", "endpoints": [] } }))));
        assert!(updater_configured(&config(serde_json::json!({ "updater": { "pubkey": "KEY", "endpoints": ["https://x/latest.json"] } }))));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(DB_URL, migrations())
                .build(),
        )
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // The updater refuses to start without a signing key, so it is only
            // switched on once plugins.updater.pubkey is set (see RELEASING.md).
            #[cfg(desktop)]
            if updater_configured(app.config()) {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            backup::start_daily_backups(app.handle().clone());
            Ok(())
        })
        .manage(auth::Session::default())
        .manage(printer::DrawerGuard::default())
        .invoke_handler(tauri::generate_handler![
            auth::auth_status,
            auth::setup_admin,
            auth::login_users,
            auth::login,
            auth::logout,
            auth::list_users,
            auth::save_user,
            shift::current_shift,
            shift::open_shift,
            shift::close_shift,
            shift::shift_summary,
            refunds::void_sale,
            refunds::refund_sale,
            reports::profit_report,
            reports::product_performance,
            reports::save_csv,
            backup::list_backups,
            backup::backup_now,
            backup::set_backup_dir,
            backup::restore_backup,
            updates_enabled,
            credit::save_customer,
            credit::receive_account_payment,
            stock::create_product,
            stock::update_product,
            stock::adjust_stock,
            stock::import_products,
            sales::complete_sale,
            printer::print_receipt,
            printer::print_test_page,
            printer::open_cash_drawer,
            printer::print_z_report,
            printer::print_account_payment,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
