// Tells a barcode scanner apart from a person typing. A scanner "types" the
// whole code very fast and then presses Enter; people type much more slowly.

export type ScanDetectorOptions = {
  /** Shortest code accepted. */
  minLength?: number;
  /** Longest pause between two scanner keystrokes, in milliseconds. */
  maxGapMs?: number;
};

export type ScanDetector = {
  /** Feed every key press. Returns the scanned code when Enter ends a scan, else null. */
  handleKey: (key: string, timeMs: number) => string | null;
  reset: () => void;
};

export function createScanDetector({ minLength = 4, maxGapMs = 50 }: ScanDetectorOptions = {}): ScanDetector {
  let buffer = "";
  let lastTime = -Infinity;

  const reset = () => {
    buffer = "";
    lastTime = -Infinity;
  };

  function handleKey(key: string, timeMs: number): string | null {
    const fast = timeMs - lastTime <= maxGapMs;

    if (key === "Enter") {
      const code = fast && buffer.length >= minLength ? buffer : null;
      reset();
      return code;
    }

    if (key.length !== 1) {
      // Shift, arrows and so on: ignore without breaking a scan in progress.
      return null;
    }

    buffer = fast ? buffer + key : key;
    lastTime = timeMs;
    return null;
  }

  return { handleKey, reset };
}
