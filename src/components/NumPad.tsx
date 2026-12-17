import { Delete } from "lucide-react";
import { cn } from "@/lib/utils";

/** An on-screen number pad that edits a text value, for touch screens. */
export function NumPad({
  value,
  onChange,
  allowPercent = false,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  allowPercent?: boolean;
  className?: string;
}) {
  function press(key: string) {
    if (key === "back") return onChange(value.slice(0, -1));
    if (key === "clear") return onChange("");
    if (key === "." && value.includes(".")) return;
    if (key === "%" && (value === "" || value.includes("%"))) return;
    if (value.includes("%")) return; // nothing after a percent sign
    const decimals = value.split(".")[1];
    if (decimals !== undefined && key !== "%" && decimals.length + key.length > 2) return;
    onChange(value + key);
  }

  const keys = ["7", "8", "9", "4", "5", "6", "1", "2", "3", allowPercent ? "%" : "00", "0", "."];

  return (
    <div className={cn("grid grid-cols-4 gap-2", className)}>
      <div className="col-span-3 grid grid-cols-3 gap-2">
        {keys.map((k) => (
          <PadKey key={k} onClick={() => press(k)}>
            {k}
          </PadKey>
        ))}
      </div>
      <div className="grid grid-rows-2 gap-2">
        <PadKey onClick={() => press("back")} aria-label="Delete last digit" className="h-full">
          <Delete className="size-6" />
        </PadKey>
        <PadKey onClick={() => press("clear")} className="h-full text-base">
          Clear
        </PadKey>
      </div>
    </div>
  );
}

function PadKey({ className, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-14 items-center justify-center rounded-lg border bg-background text-xl font-medium select-none active:bg-muted",
        className,
      )}
      {...props}
    />
  );
}
