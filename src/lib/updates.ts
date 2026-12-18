// App version and updates. Updates come from signed GitHub releases through the
// Tauri updater plugin; it is only switched on once a signing key is set up
// (see RELEASING.md).

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export { getVersion };
export type { Update };

export function updatesEnabled(): Promise<boolean> {
  return invoke("updates_enabled");
}

/** The available update, or null when this is the newest version. */
export function checkForUpdate(): Promise<Update | null> {
  return check();
}

/** Downloads and installs an update, reporting progress 0–100 (null while the size is unknown), then restarts. */
export async function installUpdate(update: Update, onProgress: (percent: number | null) => void): Promise<void> {
  let total = 0;
  let done = 0;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") total = event.data.contentLength ?? 0;
    else if (event.event === "Progress") done += event.data.chunkLength;
    onProgress(downloadPercent(done, total));
  });
  await relaunch();
}

/** Whole percent downloaded, or null when the total size is unknown. */
export function downloadPercent(done: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.min(100, Math.floor((done * 100) / total));
}
