import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));

import { downloadPercent } from "./updates";

describe("downloadPercent", () => {
  it("is null while the size is unknown", () => {
    expect(downloadPercent(500, 0)).toBeNull();
  });
  it("rounds down and stops at 100", () => {
    expect(downloadPercent(0, 1000)).toBe(0);
    expect(downloadPercent(999, 1000)).toBe(99);
    expect(downloadPercent(1000, 1000)).toBe(100);
    expect(downloadPercent(1200, 1000)).toBe(100);
  });
});
