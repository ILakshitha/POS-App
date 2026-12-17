import { useEffect } from "react";
import { Delete } from "lucide-react";
import { PIN_MAX, pressPinKey } from "@/lib/auth";
import { cn } from "@/lib/utils";

/**
 * PIN entry for touch screens: dots for the digits typed and a 0–9 pad.
 * The keyboard works too (digits, Backspace, Enter) while `listen` is true.
 */
export function PinPad({
  value,
  onChange,
  onEnter,
  listen = true,
  disabled = false,
  label = "PIN",
}: {
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  listen?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  useEffect(() => {
    if (!listen || disabled) return;
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select")) return;
      if (/^[0-9]$/.test(e.key)) onChange(pressPinKey(value, e.key));
      else if (e.key === "Backspace") onChange(pressPinKey(value, "back"));
      else if (e.key === "Enter" && onEnter) onEnter();
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listen, disabled, value, onChange, onEnter]);

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "back"];

  return (
    <div className="space-y-4">
      <div
        role="status"
        aria-label={`${label}: ${value.length} digits entered`}
        className="flex h-8 items-center justify-center gap-3"
      >
        {Array.from({ length: Math.max(4, value.length) }, (_, i) => (
          <span
            key={i}
            className={cn("size-4 rounded-full border-2 border-foreground/60", i < value.length && "bg-foreground")}
          />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            disabled={disabled || (/^[0-9]$/.test(k) && value.length >= PIN_MAX)}
            onClick={() => onChange(pressPinKey(value, k))}
            aria-label={k === "back" ? "Delete last digit" : k === "clear" ? "Clear PIN" : undefined}
            className="flex h-16 items-center justify-center rounded-lg border bg-background text-2xl font-medium select-none active:bg-muted disabled:opacity-50"
          >
            {k === "back" ? <Delete className="size-6" /> : k === "clear" ? <span className="text-base">Clear</span> : k}
          </button>
        ))}
      </div>
    </div>
  );
}
