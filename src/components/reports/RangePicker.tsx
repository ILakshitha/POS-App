import { Input } from "@/components/ui/input";
import { RANGE_PRESETS, rangeFor, type DateRange, type RangePreset } from "@/lib/reports";
import { cn } from "@/lib/utils";

/** Preset buttons plus from/to dates. `preset` is null for a custom range. */
export function RangePicker({
  range,
  preset,
  onChange,
  presets = RANGE_PRESETS.map((p) => p.preset),
}: {
  range: DateRange;
  preset: RangePreset | null;
  onChange: (range: DateRange, preset: RangePreset | null) => void;
  presets?: RangePreset[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {RANGE_PRESETS.filter((p) => presets.includes(p.preset)).map((p) => (
        <button
          key={p.preset}
          type="button"
          aria-pressed={preset === p.preset}
          onClick={() => onChange(rangeFor(p.preset, new Date()), p.preset)}
          className={cn(
            "h-10 rounded-lg border px-3 text-sm font-medium",
            preset === p.preset ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
          )}
        >
          {p.label}
        </button>
      ))}
      <div className="flex items-center gap-1">
        <Input
          type="date"
          aria-label="From"
          value={range.from}
          max={range.to}
          onChange={(e) => onChange({ ...range, from: e.target.value }, null)}
          className="h-10 w-40 text-sm"
        />
        <span className="text-muted-foreground">to</span>
        <Input
          type="date"
          aria-label="To"
          value={range.to}
          min={range.from}
          onChange={(e) => onChange({ ...range, to: e.target.value }, null)}
          className="h-10 w-40 text-sm"
        />
      </div>
    </div>
  );
}
