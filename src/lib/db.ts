import Database from "@tauri-apps/plugin-sql";

/** Must match `DB_URL` in `src-tauri/src/lib.rs`, where its migrations are registered. */
export const DB_URL = "sqlite:pos.db";

let dbPromise: Promise<Database> | null = null;

/** Opens the database once (running any pending migrations) and reuses it after. */
export function getDb(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = Database.load(DB_URL).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}
