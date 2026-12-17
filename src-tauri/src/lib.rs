mod stock;

use tauri_plugin_sql::{Migration, MigrationKind};

/// Must match `DB_URL` in `src/lib/db.ts`.
pub(crate) const DB_URL: &str = "sqlite:pos.db";

/// Never edit a migration that has already run on a real database: add a new one.
fn migrations() -> Vec<Migration> {
    vec![Migration {
        version: 1,
        description: "schema",
        sql: include_str!("../migrations/001_schema.sql"),
        kind: MigrationKind::Up,
    }]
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
        .invoke_handler(tauri::generate_handler![
            stock::create_product,
            stock::adjust_stock,
            stock::import_products
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
