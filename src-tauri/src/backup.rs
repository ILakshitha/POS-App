//! Database backups.
//!
//! - Every day the app is used, one automatic backup is made ("pos-auto-…"),
//!   and only the newest 30 automatic ones are kept.
//! - An admin can back up now ("pos-…") or restore any backup in the folder.
//!   Restoring first saves the current data ("pos-before-restore-…"), then
//!   swaps the file in and restarts the app.
//!
//! Copies are made with SQLite's `VACUUM INTO`, which gives a complete,
//! consistent file even while the app is in use.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, Pool, Sqlite};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::auth::Session;
use crate::db::{db_error, pool};
use crate::{DB_URL, MIGRATIONS};

/// Automatic backups to keep.
pub const KEEP_AUTO: usize = 30;
const DB_FILE: &str = "pos.db";

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupKind {
    Auto,
    Manual,
    BeforeRestore,
}

/// The kind and timestamp ("YYYYMMDD-HHMMSS") of a backup file name, or None if it is not one.
pub(crate) fn parse_name(name: &str) -> Option<(BackupKind, &str)> {
    let stem = name.strip_prefix("pos-")?.strip_suffix(".db")?;
    let (kind, stamp) = if let Some(s) = stem.strip_prefix("auto-") {
        (BackupKind::Auto, s)
    } else if let Some(s) = stem.strip_prefix("before-restore-") {
        (BackupKind::BeforeRestore, s)
    } else {
        (BackupKind::Manual, stem)
    };
    let b = stamp.as_bytes();
    let ok = b.len() == 15 && b[8] == b'-' && b.iter().enumerate().all(|(i, c)| i == 8 || c.is_ascii_digit());
    ok.then_some((kind, stamp))
}

pub(crate) fn file_name(kind: BackupKind, stamp: &str) -> String {
    match kind {
        BackupKind::Auto => format!("pos-auto-{stamp}.db"),
        BackupKind::Manual => format!("pos-{stamp}.db"),
        BackupKind::BeforeRestore => format!("pos-before-restore-{stamp}.db"),
    }
}

/// True if there is already an automatic backup for `day` ("YYYYMMDD").
pub(crate) fn has_auto_for_day<'a>(names: impl IntoIterator<Item = &'a str>, day: &str) -> bool {
    names
        .into_iter()
        .filter_map(parse_name)
        .any(|(kind, stamp)| kind == BackupKind::Auto && stamp.starts_with(day))
}

/// Automatic backups beyond the newest `keep`, oldest last. Other files are never touched.
pub(crate) fn auto_to_prune<'a>(names: impl IntoIterator<Item = &'a str>, keep: usize) -> Vec<String> {
    let mut autos: Vec<(&str, &str)> = names
        .into_iter()
        .filter_map(|n| parse_name(n).filter(|(k, _)| *k == BackupKind::Auto).map(|(_, s)| (s, n)))
        .collect();
    autos.sort_by(|a, b| b.0.cmp(a.0));
    autos.into_iter().skip(keep).map(|(_, n)| n.to_string()).collect()
}

// ---------- Folders ----------

fn db_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join(DB_FILE))
}

/// The backup folder: the `backup_dir` setting, or "backups" next to the database.
async fn backup_dir<R: Runtime>(app: &AppHandle<R>, pool: &Pool<Sqlite>) -> Result<PathBuf, String> {
    let custom: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'backup_dir'")
        .fetch_optional(pool)
        .await
        .map_err(db_error)?;
    match custom.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()) {
        Some(dir) => Ok(PathBuf::from(dir)),
        None => Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("backups")),
    }
}

fn file_names(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| parse_name(n).is_some())
                .collect()
        })
        .unwrap_or_default()
}

/// Local time from SQLite, the same clock invoices use.
async fn stamp(pool: &Pool<Sqlite>) -> Result<String, String> {
    sqlx::query_scalar("SELECT strftime('%Y%m%d-%H%M%S', 'now', 'localtime')")
        .fetch_one(pool)
        .await
        .map_err(db_error)
}

/// Writes a consistent copy of the database to `dir/name`.
pub(crate) async fn copy_db(pool: &Pool<Sqlite>, dir: &Path, name: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create the backup folder {}: {e}", dir.display()))?;
    let path = dir.join(name);
    if path.exists() {
        return Err(format!("{} already exists.", path.display()));
    }
    let target = path.to_str().ok_or("The backup folder's name has characters SQLite cannot use.")?;
    sqlx::query("VACUUM INTO ?")
        .bind(target)
        .execute(pool)
        .await
        .map_err(|e| format!("Backup failed: {e}"))?;
    Ok(path)
}

// ---------- Automatic daily backup ----------

/// Makes today's automatic backup if there is none yet, then prunes old ones.
/// Returns the new file name, if one was made.
pub(crate) async fn daily_backup(pool: &Pool<Sqlite>, dir: &Path) -> Result<Option<String>, String> {
    let now = stamp(pool).await?;
    let names = file_names(dir);
    let made = if has_auto_for_day(names.iter().map(String::as_str), &now[..8]) {
        None
    } else {
        let name = file_name(BackupKind::Auto, &now);
        copy_db(pool, dir, &name).await?;
        Some(name)
    };
    for old in auto_to_prune(file_names(dir).iter().map(String::as_str), KEEP_AUTO) {
        let _ = std::fs::remove_file(dir.join(old));
    }
    Ok(made)
}

/// Runs for as long as the app does: checks once a minute until the database
/// is open, then every hour, so a shop open past midnight still gets a backup.
pub fn start_daily_backups<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let wait = match pool(&app.state::<DbInstances>()).await {
                Ok(pool) => {
                    match backup_dir(&app, &pool).await {
                        Ok(dir) => {
                            if let Err(err) = daily_backup(&pool, &dir).await {
                                eprintln!("Automatic backup failed: {err}");
                            }
                        }
                        Err(err) => eprintln!("Automatic backup failed: {err}"),
                    }
                    Duration::from_secs(60 * 60)
                }
                Err(_) => Duration::from_secs(10), // the UI has not opened the database yet
            };
            tokio::time::sleep(wait).await;
        }
    });
}

// ---------- Commands (admin only) ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub name: String,
    pub kind: BackupKind,
    /// "YYYY-MM-DD HH:MM:SS"
    pub taken_at: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupList {
    pub dir: String,
    pub is_default_dir: bool,
    /// Newest first.
    pub files: Vec<BackupFile>,
}

fn readable_stamp(s: &str) -> String {
    format!("{}-{}-{} {}:{}:{}", &s[0..4], &s[4..6], &s[6..8], &s[9..11], &s[11..13], &s[13..15])
}

pub(crate) fn list_dir(dir: &Path) -> Vec<BackupFile> {
    let mut files: Vec<BackupFile> = file_names(dir)
        .into_iter()
        .filter_map(|name| {
            let (kind, stamp) = parse_name(&name)?;
            let taken_at = readable_stamp(stamp);
            let size = std::fs::metadata(dir.join(&name)).map(|m| m.len()).unwrap_or(0);
            Some(BackupFile { kind, taken_at, size, name })
        })
        .collect();
    files.sort_by(|a, b| b.taken_at.cmp(&a.taken_at).then(b.name.cmp(&a.name)));
    files
}

#[tauri::command]
pub async fn list_backups(app: AppHandle, db: State<'_, DbInstances>, session: State<'_, Session>) -> Result<BackupList, String> {
    session.require_admin()?;
    let pool = pool(&db).await?;
    let dir = backup_dir(&app, &pool).await?;
    let default = app.path().app_config_dir().map_err(|e| e.to_string())?.join("backups");
    Ok(BackupList { is_default_dir: dir == default, dir: dir.display().to_string(), files: list_dir(&dir) })
}

#[tauri::command]
pub async fn backup_now(app: AppHandle, db: State<'_, DbInstances>, session: State<'_, Session>) -> Result<String, String> {
    session.require_admin()?;
    let pool = pool(&db).await?;
    let dir = backup_dir(&app, &pool).await?;
    let name = file_name(BackupKind::Manual, &stamp(&pool).await?);
    copy_db(&pool, &dir, &name).await.map(|p| p.display().to_string())
}

/// Sets the backup folder; empty means the default. The folder must be writable.
#[tauri::command]
pub async fn set_backup_dir(db: State<'_, DbInstances>, session: State<'_, Session>, dir: String) -> Result<(), String> {
    session.require_admin()?;
    let dir = dir.trim().to_string();
    if !dir.is_empty() {
        check_writable(Path::new(&dir))?;
    }
    sqlx::query("INSERT INTO settings (key, value) VALUES ('backup_dir', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(&dir)
        .execute(&pool(&db).await?)
        .await
        .map_err(db_error)?;
    Ok(())
}

pub(crate) fn check_writable(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() {
        return Err("Enter the full path of the folder.".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("Cannot use {}: {e}", dir.display()))?;
    let probe = dir.join(".pos-write-test");
    std::fs::write(&probe, b"ok").map_err(|e| format!("Cannot write to {}: {e}", dir.display()))?;
    let _ = std::fs::remove_file(probe);
    Ok(())
}

/// Checks that a file is a sound database from this app (or an older version of it).
pub(crate) async fn check_backup_file(path: &Path) -> Result<(), String> {
    let opts = SqliteConnectOptions::new().filename(path).read_only(true).create_if_missing(false);
    let mut conn = opts.connect().await.map_err(|e| format!("This is not a database file: {e}"))?;
    let result: Result<(), String> = async {
        let check: String = sqlx::query_scalar("PRAGMA quick_check")
            .fetch_one(&mut conn)
            .await
            .map_err(|e| format!("This is not a database file: {e}"))?;
        if check != "ok" {
            return Err(format!("The backup is damaged: {check}"));
        }
        let tables: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('products', 'sales', 'users', 'settings')",
        )
        .fetch_one(&mut conn)
        .await
        .map_err(db_error)?;
        if tables != 4 {
            return Err("This file is not a backup of this app.".into());
        }
        // Tests apply the migrations directly, without the plugin's table.
        let has_versions: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'")
                .fetch_one(&mut conn)
                .await
                .map_err(db_error)?;
        if has_versions == 1 {
            let version: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations")
                .fetch_one(&mut conn)
                .await
                .map_err(db_error)?;
            let newest = MIGRATIONS.last().map(|m| m.0).unwrap_or(0);
            if version > newest {
                return Err("This backup is from a newer version of the app. Update the app first.".into());
            }
        }
        Ok(())
    }
    .await;
    let _ = conn.close().await;
    result
}

/// Replaces the database with a backup and restarts the app. The current data
/// is backed up first, so a restore can itself be undone.
#[tauri::command]
pub async fn restore_backup(
    app: AppHandle,
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    name: String,
) -> Result<(), String> {
    session.require_admin()?;
    if parse_name(&name).is_none() {
        return Err("That is not a backup file.".into());
    }
    let pool = pool(&db).await?;
    let dir = backup_dir(&app, &pool).await?;
    let source = dir.join(&name);
    check_backup_file(&source).await?;

    // Keep what is there now.
    let safety = file_name(BackupKind::BeforeRestore, &stamp(&pool).await?);
    copy_db(&pool, &dir, &safety).await?;

    // Stage the copy next to the database, so the final swap is a rename.
    let live = db_path(&app)?;
    let staged = live.with_extension("db.restoring");
    std::fs::copy(&source, &staged).map_err(|e| format!("Could not copy the backup: {e}"))?;

    // Close the database: nothing may write to the old file after this.
    if let Some(DbPool::Sqlite(p)) = db.0.write().await.remove(DB_URL) {
        p.close().await;
    }
    drop(pool);
    for suffix in ["db-wal", "db-shm"] {
        let _ = std::fs::remove_file(live.with_extension(suffix));
    }
    std::fs::rename(&staged, &live).map_err(|e| {
        format!("Could not put the backup in place ({e}). Your data was saved as {safety}. Restart the app.")
    })?;
    // The restart also ends the session: everyone logs in again.
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    #[test]
    fn names() {
        assert_eq!(parse_name("pos-auto-20261218-093000.db"), Some((BackupKind::Auto, "20261218-093000")));
        assert_eq!(parse_name("pos-20261218-093000.db"), Some((BackupKind::Manual, "20261218-093000")));
        assert_eq!(parse_name("pos-before-restore-20261218-093000.db"), Some((BackupKind::BeforeRestore, "20261218-093000")));
        for bad in ["pos.db", "pos-auto-2026.db", "pos-auto-20261218-0930000.db", "notes.txt", "pos-20261218_093000.db", "pos-auto-20261218-093000.db.restoring"] {
            assert_eq!(parse_name(bad), None, "{bad}");
        }
        assert_eq!(file_name(BackupKind::Auto, "20261218-093000"), "pos-auto-20261218-093000.db");
        assert_eq!(readable_stamp("20261218-093005"), "2026-12-18 09:30:05");
    }

    #[test]
    fn one_automatic_backup_a_day() {
        let names = ["pos-auto-20261217-080000.db", "pos-20261218-090000.db"];
        assert!(!has_auto_for_day(names, "20261218"), "a manual backup does not count");
        assert!(has_auto_for_day(names, "20261217"));
    }

    #[test]
    fn keeps_the_newest_automatic_backups() {
        let mut names: Vec<String> = (1..=33).map(|d| format!("pos-auto-202612{:02}-080000.db", d % 31 + 1)).collect();
        names.push("pos-20261101-080000.db".into());
        names.push("pos-before-restore-20261101-080000.db".into());
        names.push("other.db".into());
        let prune = auto_to_prune(names.iter().map(String::as_str), 30);
        assert_eq!(prune.len(), 3);
        // The oldest automatic ones go; manual and safety copies stay.
        assert!(prune.iter().all(|n| n.starts_with("pos-auto-2026120")));
        assert!(prune.contains(&"pos-auto-20261201-080000.db".to_string()));
        assert!(auto_to_prune(["pos-auto-20261218-080000.db"], 30).is_empty());
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pos-backup-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// A migrated database in a file. (VACUUM INTO from an in-memory database
    /// writes its copy to memory too, so backups need a real file to test.)
    async fn file_db(tag: &str) -> Pool<Sqlite> {
        let path = std::env::temp_dir().join(format!("pos-backup-src-{tag}-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true))
            .await
            .unwrap();
        for (_, _, sql) in crate::MIGRATIONS {
            sqlx::raw_sql(*sql).execute(&pool).await.unwrap();
        }
        pool
    }

    #[test]
    fn daily_backup_copies_prunes_and_is_valid() {
        run(async {
            let db = file_db("daily").await;
            sqlx::query("INSERT INTO products (name, sell_price) VALUES ('Tea', 250)").execute(&db).await.unwrap();
            let dir = temp_dir("daily");
            std::fs::create_dir_all(&dir).unwrap();
            for d in 1..=31 {
                std::fs::write(dir.join(format!("pos-auto-202001{d:02}-080000.db")), b"old").unwrap();
            }
            std::fs::write(dir.join("pos-20200101-080000.db"), b"manual").unwrap();

            let made = daily_backup(&db, &dir).await.unwrap().expect("a backup today");
            assert!(made.starts_with("pos-auto-"));
            // Second run the same day: nothing new.
            assert_eq!(daily_backup(&db, &dir).await.unwrap(), None);

            let files = list_dir(&dir);
            assert_eq!(files.iter().filter(|f| f.kind == BackupKind::Auto).count(), KEEP_AUTO);
            assert!(files.iter().any(|f| f.name == "pos-20200101-080000.db"));
            assert_eq!(files[0].name, made, "newest first");

            // The copy is a real, complete database.
            check_backup_file(&dir.join(&made)).await.unwrap();
            let copy = sqlx::sqlite::SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(dir.join(&made)).read_only(true))
                .await
                .unwrap();
            let name: String = sqlx::query_scalar("SELECT name FROM products").fetch_one(&copy).await.unwrap();
            assert_eq!(name, "Tea");
            copy.close().await;

            // Junk is refused for restore.
            assert!(check_backup_file(&dir.join("pos-20200101-080000.db")).await.is_err());
            std::fs::remove_dir_all(&dir).unwrap();
        });
    }

    #[test]
    fn refuses_backups_from_other_apps_or_newer_versions() {
        run(async {
            let dir = temp_dir("check");
            std::fs::create_dir_all(&dir).unwrap();
            let other = dir.join("other.db");
            let opts = SqliteConnectOptions::new().filename(&other).create_if_missing(true);
            let mut conn = opts.connect().await.unwrap();
            sqlx::query("CREATE TABLE notes (x)").execute(&mut conn).await.unwrap();
            conn.close().await.unwrap();
            assert!(check_backup_file(&other).await.unwrap_err().contains("not a backup"));

            let db = file_db("check").await;
            let path = copy_db(&db, &dir, "pos-20261218-090000.db").await.unwrap();
            let opts = SqliteConnectOptions::new().filename(&path);
            let mut conn = opts.connect().await.unwrap();
            sqlx::query("CREATE TABLE _sqlx_migrations (version INTEGER)").execute(&mut conn).await.unwrap();
            sqlx::query("INSERT INTO _sqlx_migrations VALUES (999)").execute(&mut conn).await.unwrap();
            conn.close().await.unwrap();
            assert!(check_backup_file(&path).await.unwrap_err().contains("newer version"));

            // Copying over an existing file is refused.
            assert!(copy_db(&db, &dir, "pos-20261218-090000.db").await.is_err());
            assert!(check_backup_file(&dir.join("missing.db")).await.is_err());
            std::fs::remove_dir_all(&dir).unwrap();
        });
    }

    #[test]
    fn backup_folder_must_be_writable() {
        assert!(check_writable(Path::new("relative/folder")).is_err());
        let dir = temp_dir("writable");
        check_writable(&dir).unwrap();
        assert!(dir.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
