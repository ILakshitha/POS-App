//! Access to the SQL plugin's connection pool from Rust commands.
//! The pool is opened by `getDb()` in `src/lib/db.ts` when the app starts.

use sqlx::{Pool, Sqlite};
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::DB_URL;

pub fn db_error(err: sqlx::Error) -> String {
    err.to_string()
}

pub async fn pool(instances: &DbInstances) -> Result<Pool<Sqlite>, String> {
    instances
        .0
        .read()
        .await
        .get(DB_URL)
        .and_then(|db| match db {
            DbPool::Sqlite(pool) => Some(pool.clone()),
            #[allow(unreachable_patterns)]
            _ => None,
        })
        .ok_or_else(|| "The database is not open yet.".to_string())
}
