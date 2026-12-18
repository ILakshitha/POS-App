// Database backups. Copying, listing and restoring files is done by Rust
// (src-tauri/src/backup.rs); this file holds the wrappers and display helpers.

import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db";

export type BackupKind = "auto" | "manual" | "beforeRestore";

export interface BackupFile {
  name: string;
  kind: BackupKind;
  /** "YYYY-MM-DD HH:MM:SS", local time */
  takenAt: string;
  size: number;
}

export interface BackupList {
  dir: string;
  isDefaultDir: boolean;
  /** Newest first. */
  files: BackupFile[];
}

/** How many automatic backups are kept (matches KEEP_AUTO in backup.rs). */
export const KEEP_AUTO = 30;

export function backupKindLabel(kind: BackupKind): string {
  switch (kind) {
    case "auto":
      return "Automatic";
    case "manual":
      return "Manual";
    case "beforeRestore":
      return "Before restore";
  }
}

/** "820 B", "14.2 KB", "3.5 MB" */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/**
 * A one-line health note about automatic backups, given the list (newest first)
 * and today's date as "YYYY-MM-DD". Warn when none was made today or yesterday.
 */
export function backupHealth(files: BackupFile[], today: string): { ok: boolean; text: string } {
  const last = files.find((f) => f.kind === "auto");
  if (!last) return { ok: false, text: "No automatic backup in this folder yet. One is made within the hour while the app is open." };
  const day = last.takenAt.slice(0, 10);
  const days = daysBetween(day, today);
  if (days <= 0) return { ok: true, text: `Last automatic backup: today at ${last.takenAt.slice(11, 16)}.` };
  if (days === 1) return { ok: true, text: `Last automatic backup: yesterday at ${last.takenAt.slice(11, 16)}.` };
  return { ok: false, text: `Last automatic backup was ${days} days ago (${day}). Check the backup folder can be written to.` };
}

function daysBetween(from: string, to: string): number {
  const ms = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  return Math.round(ms / 86_400_000);
}

export async function listBackups(): Promise<BackupList> {
  await getDb();
  return invoke("list_backups");
}

/** Makes a manual backup now. Returns the file name. */
export async function backupNow(): Promise<string> {
  await getDb();
  return invoke("backup_now");
}

/** Sets the backup folder. An empty string goes back to the default folder. */
export async function setBackupDir(dir: string): Promise<void> {
  await getDb();
  await invoke("set_backup_dir", { dir });
}

/** Replaces the database with a backup. The app restarts when it succeeds. */
export async function restoreBackup(name: string): Promise<void> {
  await getDb();
  await invoke("restore_backup", { name });
}
