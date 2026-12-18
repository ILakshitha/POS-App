import { describe, expect, it } from "vitest";
import { backupHealth, backupKindLabel, formatFileSize, type BackupFile } from "./backup";

const file = (kind: BackupFile["kind"], takenAt: string): BackupFile => ({ name: "x", kind, takenAt, size: 1 });

describe("formatFileSize", () => {
  it("uses bytes, then one decimal", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(1023)).toBe("1023 B");
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(14_540)).toBe("14.2 KB");
    expect(formatFileSize(3_670_016)).toBe("3.5 MB");
    expect(formatFileSize(5 * 1024 ** 4)).toBe("5120.0 GB");
  });
});

describe("backupKindLabel", () => {
  it("names each kind", () => {
    expect(backupKindLabel("auto")).toBe("Automatic");
    expect(backupKindLabel("manual")).toBe("Manual");
    expect(backupKindLabel("beforeRestore")).toBe("Before restore");
  });
});

describe("backupHealth", () => {
  it("warns when there is no automatic backup", () => {
    const h = backupHealth([file("manual", "2026-12-18 09:00:00")], "2026-12-18");
    expect(h.ok).toBe(false);
    expect(h.text).toMatch(/No automatic backup/);
  });

  it("uses the newest automatic backup, ignoring manual ones", () => {
    const files = [file("manual", "2026-12-18 10:00:00"), file("auto", "2026-12-18 08:05:00"), file("auto", "2026-12-17 08:00:00")];
    expect(backupHealth(files, "2026-12-18")).toEqual({ ok: true, text: "Last automatic backup: today at 08:05." });
  });

  it("accepts yesterday, warns after that", () => {
    expect(backupHealth([file("auto", "2026-12-31 23:59:00")], "2027-01-01")).toEqual({
      ok: true,
      text: "Last automatic backup: yesterday at 23:59.",
    });
    const old = backupHealth([file("auto", "2026-12-15 08:00:00")], "2026-12-18");
    expect(old.ok).toBe(false);
    expect(old.text).toMatch(/3 days ago \(2026-12-15\)/);
  });
});
