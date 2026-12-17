import { useEffect, useRef } from "react";
import { createScanDetector } from "@/lib/scanner";

/**
 * Calls `onScan` when a barcode scanner types a code ending in Enter, wherever
 * focus is on the page. The Enter that ends a scan is stopped so it does not
 * also press a focused button. Turn it off while a dialog is open.
 */
export function useBarcodeScanner(onScan: (code: string) => void, enabled: boolean): void {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled) return;
    const detector = createScanDetector();
    function onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const code = detector.handleKey(e.key, e.timeStamp);
      if (code) {
        e.preventDefault();
        e.stopPropagation();
        onScanRef.current(code);
      }
    }
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [enabled]);
}
