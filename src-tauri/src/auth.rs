//! Users, PINs and who is logged in.
//!
//! PINs are hashed with argon2 here and never leave Rust in plain text: the UI
//! sends the PIN once, it is checked or hashed, and only the hash is stored.
//!
//! The logged-in user lives in Rust (`Session`), not in the UI. Commands that
//! need a user or an admin read it from here, so the UI cannot claim to be
//! someone else by sending a different user id.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite, SqliteConnection};
use tauri::State;
use tauri_plugin_sql::DbInstances;

use crate::db::{db_error, pool};

/// Stored as the PIN hash of the placeholder "Owner" from migration 002. Never a valid hash.
const NO_PIN: &str = "!";
/// Wrong PINs in a row before a user is locked out for a while.
const MAX_FAILURES: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUser {
    pub id: i64,
    pub name: String,
    pub role: String,
}

impl SessionUser {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
}

#[derive(Default)]
struct SessionState {
    user: Option<SessionUser>,
    /// Wrong PINs per user: how many in a row, and when the last one was.
    failures: HashMap<i64, (u32, Instant)>,
}

/// Who is logged in. Registered with `.manage(Session::default())`.
#[derive(Default)]
pub struct Session(Mutex<SessionState>);

impl Session {
    fn state(&self) -> std::sync::MutexGuard<'_, SessionState> {
        // A panic while holding the lock leaves the data usable; carry on with it.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn user(&self) -> Option<SessionUser> {
        self.state().user.clone()
    }

    fn set_user(&self, user: Option<SessionUser>) {
        self.state().user = user;
    }

    /// The logged-in user, or an error if nobody is.
    pub fn require_user(&self) -> Result<SessionUser, String> {
        self.user().ok_or_else(|| "Please log in first.".to_string())
    }

    /// The logged-in user if they are an admin, or an error.
    pub fn require_admin(&self) -> Result<SessionUser, String> {
        let user = self.require_user()?;
        if user.is_admin() {
            Ok(user)
        } else {
            Err("Only an admin can do this.".into())
        }
    }

    /// Seconds left before `user_id` may try again, if they are locked out.
    fn locked_for(&self, user_id: i64, now: Instant) -> Option<u64> {
        let state = self.state();
        let &(count, last) = state.failures.get(&user_id)?;
        lockout_left(count, last, now).map(|d| d.as_secs().max(1))
    }

    fn record_failure(&self, user_id: i64, now: Instant) -> u32 {
        let mut state = self.state();
        let entry = state.failures.entry(user_id).or_insert((0, now));
        // After a lockout has passed, start counting again.
        if entry.0 >= MAX_FAILURES && lockout_left(entry.0, entry.1, now).is_none() {
            entry.0 = 0;
        }
        entry.0 += 1;
        entry.1 = now;
        entry.0
    }

    fn clear_failures(&self, user_id: i64) {
        self.state().failures.remove(&user_id);
    }
}

/// How long a user still has to wait, given `count` wrong PINs in a row, the last at `last`.
fn lockout_left(count: u32, last: Instant, now: Instant) -> Option<Duration> {
    if count < MAX_FAILURES {
        return None;
    }
    LOCKOUT.checked_sub(now.saturating_duration_since(last)).filter(|d| !d.is_zero())
}

// ---------- PINs ----------

/// A PIN is 4 to 8 digits.
pub(crate) fn validate_pin(pin: &str) -> Result<(), String> {
    if (4..=8).contains(&pin.len()) && pin.bytes().all(|b| b.is_ascii_digit()) {
        Ok(())
    } else {
        Err("A PIN must be 4 to 8 digits.".into())
    }
}

pub(crate) fn hash_pin(pin: &str) -> Result<String, String> {
    validate_pin(pin)?;
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pin.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("Could not hash the PIN: {e}"))
}

/// False for a wrong PIN and for anything that is not an argon2 hash (such as `NO_PIN`).
pub(crate) fn verify_pin(pin: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|parsed| Argon2::default().verify_password(pin.as_bytes(), &parsed).is_ok())
        .unwrap_or(false)
}

/// Hashing is deliberately slow, so it runs off the async threads.
async fn hash_pin_blocking(pin: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || hash_pin(&pin))
        .await
        .map_err(|e| e.to_string())?
}

async fn verify_pin_blocking(pin: String, hash: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || verify_pin(&pin, &hash))
        .await
        .unwrap_or(false)
}

// ---------- Names ----------

/// A username made from a display name: lowercase letters and digits joined by dots.
pub(crate) fn username_base(name: &str) -> String {
    let words: Vec<String> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| w.to_ascii_lowercase())
        .collect();
    if words.is_empty() { "user".into() } else { words.join(".") }
}

/// A username for `name` that no other user has: "anne", then "anne2", "anne3"...
async fn unique_username(conn: &mut SqliteConnection, name: &str, except_id: Option<i64>) -> Result<String, String> {
    let base = username_base(name);
    for n in 1.. {
        let candidate = if n == 1 { base.clone() } else { format!("{base}{n}") };
        let taken: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE username = ? AND id IS NOT ?")
            .bind(&candidate)
            .bind(except_id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(db_error)?;
        if taken.is_none() {
            return Ok(candidate);
        }
    }
    unreachable!()
}

fn clean_name(name: &str) -> Result<String, String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        Err("Enter a name.".into())
    } else if name.chars().count() > 40 {
        Err("A name can be at most 40 characters.".into())
    } else {
        Ok(name)
    }
}

fn check_role(role: &str) -> Result<(), String> {
    match role {
        "admin" | "cashier" => Ok(()),
        _ => Err(format!("Unknown role: {role}")),
    }
}

// ---------- Status, first run, login ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    /// True until an admin with a PIN exists: the app shows the first-run screen.
    pub needs_setup: bool,
    pub user: Option<SessionUser>,
}

async fn needs_setup(pool: &Pool<Sqlite>) -> Result<bool, String> {
    let admins: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND pin_hash <> ?",
    )
    .bind(NO_PIN)
    .fetch_one(pool)
    .await
    .map_err(db_error)?;
    Ok(admins == 0)
}

#[tauri::command]
pub async fn auth_status(db: State<'_, DbInstances>, session: State<'_, Session>) -> Result<AuthStatus, String> {
    let pool = pool(&db).await?;
    Ok(AuthStatus { needs_setup: needs_setup(&pool).await?, user: session.user() })
}

/// First run: creates the admin and logs them in. Refused once an admin exists.
#[tauri::command]
pub async fn setup_admin(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    name: String,
    pin: String,
) -> Result<SessionUser, String> {
    let pool = pool(&db).await?;
    let hash = hash_pin_blocking(pin).await?;
    let user = create_first_admin(&pool, &name, &hash).await?;
    session.set_user(Some(user.clone()));
    Ok(user)
}

/// Turns the placeholder Owner into the real admin, so sales made before this
/// stay linked to them. If there is no placeholder, adds a new admin.
async fn create_first_admin(pool: &Pool<Sqlite>, name: &str, pin_hash: &str) -> Result<SessionUser, String> {
    let name = clean_name(name)?;
    let mut tx = pool.begin().await.map_err(db_error)?;
    let ready: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND pin_hash <> ?",
    )
    .bind(NO_PIN)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    if ready > 0 {
        return Err("The admin has already been set up. Log in instead.".into());
    }

    let placeholder: Option<i64> =
        sqlx::query_scalar("SELECT id FROM users WHERE role = 'admin' AND pin_hash = ? ORDER BY id LIMIT 1")
            .bind(NO_PIN)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_error)?;
    let username = unique_username(&mut tx, &name, placeholder).await?;
    let id = match placeholder {
        Some(id) => {
            sqlx::query("UPDATE users SET name = ?, username = ?, pin_hash = ?, is_active = 1 WHERE id = ?")
                .bind(&name)
                .bind(&username)
                .bind(pin_hash)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?;
            id
        }
        None => sqlx::query("INSERT INTO users (name, username, pin_hash, role) VALUES (?, ?, ?, 'admin')")
            .bind(&name)
            .bind(&username)
            .bind(pin_hash)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?
            .last_insert_rowid(),
    };
    tx.commit().await.map_err(db_error)?;
    Ok(SessionUser { id, name, role: "admin".into() })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginUser {
    pub id: i64,
    pub name: String,
    pub role: String,
}

/// The users shown on the login screen: active, with a PIN set.
#[tauri::command]
pub async fn login_users(db: State<'_, DbInstances>) -> Result<Vec<LoginUser>, String> {
    let rows: Vec<(i64, String, String)> = sqlx::query_as(
        "SELECT id, name, role FROM users WHERE is_active = 1 AND pin_hash <> ? ORDER BY name COLLATE NOCASE",
    )
    .bind(NO_PIN)
    .fetch_all(&pool(&db).await?)
    .await
    .map_err(db_error)?;
    Ok(rows.into_iter().map(|(id, name, role)| LoginUser { id, name, role }).collect())
}

#[tauri::command]
pub async fn login(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    user_id: i64,
    pin: String,
) -> Result<SessionUser, String> {
    let pool = pool(&db).await?;
    check_login(&pool, &session, user_id, pin, Instant::now()).await
}

async fn check_login(
    pool: &Pool<Sqlite>,
    session: &Session,
    user_id: i64,
    pin: String,
    now: Instant,
) -> Result<SessionUser, String> {
    if let Some(secs) = session.locked_for(user_id, now) {
        return Err(format!("Too many wrong PINs. Try again in {secs} seconds."));
    }
    let row: Option<(String, String, String)> =
        sqlx::query_as("SELECT name, role, pin_hash FROM users WHERE id = ? AND is_active = 1")
            .bind(user_id)
            .fetch_optional(pool)
            .await
            .map_err(db_error)?;
    let Some((name, role, hash)) = row else {
        return Err("That user cannot log in.".into());
    };
    if !verify_pin_blocking(pin, hash).await {
        let count = session.record_failure(user_id, now);
        return Err(if count >= MAX_FAILURES {
            format!("Wrong PIN. Too many tries: wait {} seconds.", LOCKOUT.as_secs())
        } else {
            "Wrong PIN.".into()
        });
    }
    session.clear_failures(user_id);
    let user = SessionUser { id: user_id, name, role };
    session.set_user(Some(user.clone()));
    Ok(user)
}

#[tauri::command]
pub fn logout(session: State<'_, Session>) {
    session.set_user(None);
}

// ---------- Managing users (admin only) ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserRow {
    pub id: i64,
    pub name: String,
    pub username: String,
    pub role: String,
    pub is_active: bool,
    pub has_pin: bool,
}

#[tauri::command]
pub async fn list_users(db: State<'_, DbInstances>, session: State<'_, Session>) -> Result<Vec<UserRow>, String> {
    session.require_admin()?;
    let rows: Vec<(i64, String, String, String, bool, bool)> = sqlx::query_as(
        "SELECT id, name, username, role, is_active, pin_hash <> ? FROM users
         ORDER BY is_active DESC, name COLLATE NOCASE",
    )
    .bind(NO_PIN)
    .fetch_all(&pool(&db).await?)
    .await
    .map_err(db_error)?;
    Ok(rows
        .into_iter()
        .map(|(id, name, username, role, is_active, has_pin)| UserRow { id, name, username, role, is_active, has_pin })
        .collect())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserInput {
    /// None to add a user.
    pub id: Option<i64>,
    pub name: String,
    pub role: String,
    pub is_active: bool,
    /// Required for a new user. For an existing one, None keeps the current PIN.
    pub pin: Option<String>,
}

/// Adds or edits a user. Returns the user's id.
#[tauri::command]
pub async fn save_user(
    db: State<'_, DbInstances>,
    session: State<'_, Session>,
    user: UserInput,
) -> Result<i64, String> {
    let me = session.require_admin()?;
    let pin_hash = match user.pin.clone().filter(|p| !p.is_empty()) {
        Some(pin) => Some(hash_pin_blocking(pin).await?),
        None => None,
    };
    let pool = pool(&db).await?;
    let id = write_user(&pool, &me, &user, pin_hash.as_deref()).await?;
    // Editing yourself: keep the session's name and role up to date.
    if id == me.id {
        session.set_user(Some(SessionUser { id, name: clean_name(&user.name)?, role: user.role.clone() }));
    }
    Ok(id)
}

async fn write_user(pool: &Pool<Sqlite>, me: &SessionUser, user: &UserInput, pin_hash: Option<&str>) -> Result<i64, String> {
    let name = clean_name(&user.name)?;
    check_role(&user.role)?;
    let mut tx = pool.begin().await.map_err(db_error)?;

    let id = match user.id {
        None => {
            let pin_hash = pin_hash.ok_or("A new user needs a PIN.")?;
            let username = unique_username(&mut tx, &name, None).await?;
            sqlx::query("INSERT INTO users (name, username, pin_hash, role, is_active) VALUES (?, ?, ?, ?, ?)")
                .bind(&name)
                .bind(&username)
                .bind(pin_hash)
                .bind(&user.role)
                .bind(user.is_active)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?
                .last_insert_rowid()
        }
        Some(id) => {
            if id == me.id && !user.is_active {
                return Err("You cannot turn off your own account.".into());
            }
            let found = sqlx::query("UPDATE users SET name = ?, role = ?, is_active = ?, pin_hash = COALESCE(?, pin_hash) WHERE id = ?")
                .bind(&name)
                .bind(&user.role)
                .bind(user.is_active)
                .bind(pin_hash)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db_error)?
                .rows_affected();
            if found == 0 {
                return Err("That user no longer exists.".into());
            }
            id
        }
    };

    // Checked after the change, inside the transaction: someone must still be able to run the shop.
    let admins: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND pin_hash <> ?",
    )
    .bind(NO_PIN)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_error)?;
    if admins == 0 {
        return Err("There must be at least one active admin.".into());
    }

    tx.commit().await.map_err(db_error)?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_db;

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    #[test]
    fn pin_rules() {
        for ok in ["1234", "00000000", "987654"] {
            assert!(validate_pin(ok).is_ok(), "{ok}");
        }
        for bad in ["", "123", "123456789", "12a4", " 1234", "١٢٣٤"] {
            assert!(validate_pin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn hashes_and_verifies_pins() {
        let hash = hash_pin("4821").unwrap();
        assert!(hash.starts_with("$argon2"));
        assert!(!hash.contains("4821"));
        assert!(verify_pin("4821", &hash));
        assert!(!verify_pin("4822", &hash));
        // Salted: the same PIN hashes differently each time.
        assert_ne!(hash, hash_pin("4821").unwrap());
        // The placeholder and junk never verify.
        assert!(!verify_pin("4821", NO_PIN));
        assert!(!verify_pin("", ""));
        assert!(hash_pin("12").is_err());
    }

    #[test]
    fn usernames_from_names() {
        assert_eq!(username_base("Anne Perera"), "anne.perera");
        assert_eq!(username_base("  Kamal  "), "kamal");
        assert_eq!(username_base("!!!"), "user");
        assert_eq!(username_base("Nimal-2"), "nimal.2");
    }

    #[test]
    fn lockout_after_five_wrong_pins() {
        let now = Instant::now();
        assert_eq!(lockout_left(4, now, now), None);
        assert_eq!(lockout_left(5, now, now), Some(LOCKOUT));
        assert_eq!(lockout_left(5, now, now + Duration::from_secs(10)), Some(Duration::from_secs(20)));
        assert_eq!(lockout_left(5, now, now + LOCKOUT), None);
    }

    #[test]
    fn role_checks() {
        let session = Session::default();
        assert_eq!(session.require_user().unwrap_err(), "Please log in first.");
        session.set_user(Some(SessionUser { id: 2, name: "Kamal".into(), role: "cashier".into() }));
        assert!(session.require_user().is_ok());
        assert_eq!(session.require_admin().unwrap_err(), "Only an admin can do this.");
        session.set_user(Some(SessionUser { id: 1, name: "Anne".into(), role: "admin".into() }));
        assert!(session.require_admin().is_ok());
    }

    #[test]
    fn first_run_turns_the_placeholder_into_the_admin() {
        run(async {
            let db = test_db().await;
            assert!(needs_setup(&db).await.unwrap());
            let hash = hash_pin("2468").unwrap();
            let admin = create_first_admin(&db, " Anne  Perera ", &hash).await.unwrap();
            // The placeholder from migration 002 has id 1 and is reused.
            assert_eq!(admin, SessionUser { id: 1, name: "Anne Perera".into(), role: "admin".into() });
            let (username, stored): (String, String) =
                sqlx::query_as("SELECT username, pin_hash FROM users WHERE id = 1").fetch_one(&db).await.unwrap();
            assert_eq!(username, "anne.perera");
            assert_eq!(stored, hash);
            assert!(!needs_setup(&db).await.unwrap());
            // Only once.
            assert!(create_first_admin(&db, "Someone", &hash).await.is_err());
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users").fetch_one(&db).await.unwrap();
            assert_eq!(count, 1);
        });
    }

    #[test]
    fn login_checks_the_pin_and_locks_out() {
        run(async {
            let db = test_db().await;
            create_first_admin(&db, "Anne", &hash_pin("2468").unwrap()).await.unwrap();
            let session = Session::default();
            let now = Instant::now();

            assert_eq!(check_login(&db, &session, 1, "1111".into(), now).await.unwrap_err(), "Wrong PIN.");
            assert!(session.user().is_none());
            let user = check_login(&db, &session, 1, "2468".into(), now).await.unwrap();
            assert_eq!(user.name, "Anne");
            assert_eq!(session.user(), Some(user));

            for _ in 0..4 {
                assert_eq!(check_login(&db, &session, 1, "0000".into(), now).await.unwrap_err(), "Wrong PIN.");
            }
            assert!(check_login(&db, &session, 1, "0000".into(), now).await.unwrap_err().contains("Too many tries"));
            // Locked: even the right PIN is refused until the wait is over.
            assert!(check_login(&db, &session, 1, "2468".into(), now).await.unwrap_err().contains("Try again in"));
            assert!(check_login(&db, &session, 1, "2468".into(), now + LOCKOUT).await.is_ok());

            // Unknown and inactive users cannot log in.
            assert!(check_login(&db, &session, 99, "2468".into(), now).await.is_err());
        });
    }

    #[test]
    fn managing_users_keeps_an_admin() {
        run(async {
            let db = test_db().await;
            let me = create_first_admin(&db, "Anne", &hash_pin("2468").unwrap()).await.unwrap();
            let kamal = UserInput { id: None, name: "Kamal".into(), role: "cashier".into(), is_active: true, pin: None };
            assert_eq!(write_user(&db, &me, &kamal, None).await.unwrap_err(), "A new user needs a PIN.");
            let kamal_hash = hash_pin("1357").unwrap();
            let kamal_id = write_user(&db, &me, &kamal, Some(&kamal_hash)).await.unwrap();

            // A second Kamal gets a different username.
            let kamal2_id = write_user(&db, &me, &kamal, Some(&kamal_hash)).await.unwrap();
            let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = ?")
                .bind(kamal2_id).fetch_one(&db).await.unwrap();
            assert_eq!(username, "kamal2");

            // Editing without a PIN keeps the old one.
            let edit = UserInput { id: Some(kamal_id), name: "Kamal S".into(), role: "cashier".into(), is_active: false, pin: None };
            write_user(&db, &me, &edit, None).await.unwrap();
            let (name, active, hash): (String, bool, String) =
                sqlx::query_as("SELECT name, is_active, pin_hash FROM users WHERE id = ?")
                    .bind(kamal_id).fetch_one(&db).await.unwrap();
            assert_eq!((name.as_str(), active, hash.as_str()), ("Kamal S", false, kamal_hash.as_str()));

            // The last admin cannot be demoted, and you cannot turn yourself off.
            let demote = UserInput { id: Some(me.id), name: "Anne".into(), role: "cashier".into(), is_active: true, pin: None };
            assert_eq!(write_user(&db, &me, &demote, None).await.unwrap_err(), "There must be at least one active admin.");
            let role: String = sqlx::query_scalar("SELECT role FROM users WHERE id = ?").bind(me.id).fetch_one(&db).await.unwrap();
            assert_eq!(role, "admin");
            let off = UserInput { id: Some(me.id), name: "Anne".into(), role: "admin".into(), is_active: false, pin: None };
            assert!(write_user(&db, &me, &off, None).await.is_err());

            let bad_role = UserInput { id: None, name: "X".into(), role: "boss".into(), is_active: true, pin: None };
            assert!(write_user(&db, &me, &bad_role, Some(&kamal_hash)).await.is_err());
        });
    }
}
