import { describe, expect, it } from "vitest";
import { createScanDetector } from "./scanner";

/** Feeds keys `gap` ms apart, starting at `start`. Returns what Enter produced. */
function feed(keys: string[], gap: number, start = 1000, detector = createScanDetector()) {
  let result: string | null = null;
  keys.forEach((key, i) => {
    const r = detector.handleKey(key, start + i * gap);
    if (key === "Enter") result = r;
  });
  return result;
}

const keysOf = (code: string) => [...code, "Enter"];

describe("createScanDetector", () => {
  it("detects a fast code ending in Enter", () => {
    expect(feed(keysOf("4792024011014"), 10)).toBe("4792024011014");
  });

  it("ignores slow typing", () => {
    expect(feed(keysOf("4792024011014"), 150)).toBeNull();
  });

  it("ignores codes that are too short", () => {
    expect(feed(keysOf("123"), 5)).toBeNull();
  });

  it("ignores Enter on its own", () => {
    expect(feed(["Enter"], 5)).toBeNull();
  });

  it("ignores a slow Enter after a fast code", () => {
    const d = createScanDetector();
    [..."12345"].forEach((k, i) => d.handleKey(k, 1000 + i * 10));
    expect(d.handleKey("Enter", 1040 + 500)).toBeNull();
  });

  it("starts again after a pause, so typed letters do not prefix a scan", () => {
    const d = createScanDetector();
    d.handleKey("a", 0);
    d.handleKey("b", 300);
    expect(feed(keysOf("88889999"), 10, 2000, d)).toBe("88889999");
  });

  it("ignores modifier keys during a scan", () => {
    expect(feed(["A", "Shift", "B", "C", "1", "2", "Enter"], 8)).toBe("ABC12");
  });

  it("detects scans one after another", () => {
    const d = createScanDetector();
    expect(feed(keysOf("11112222"), 10, 0, d)).toBe("11112222");
    expect(feed(keysOf("33334444"), 10, 500, d)).toBe("33334444");
  });

  it("uses its options", () => {
    const d = createScanDetector({ minLength: 2, maxGapMs: 100 });
    expect(feed(keysOf("12"), 90, 0, d)).toBe("12");
  });
});
