mod auth;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(DB_URL, migrations())
                .build(),
        )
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
            reports::save_csv,
            stock::create_product,
            stock::update_product,
            stock::adjust_stock,
            stock::import_products,
            sales::complete_sale,
            printer::print_receipt,
            printer::print_test_page,
            printer::open_cash_drawer,
            printer::print_z_report,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
