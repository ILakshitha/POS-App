import { Fragment, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { TableCell, TableHead, TableRow } from "@/components/ui/table";
import { R, ReportTable } from "@/components/reports/ReportTable";
import { useCurrency } from "@/hooks/useCatalog";
import {
  abcAnalysis,
  abcCsvRows,
  deadStock,
  deadStockCsvRows,
  DEFAULT_REORDER,
  formatSpeed,
  productPerformance,
  reorderCsvRows,
  reorderData,
  reorderList,
  type AbcClass,
} from "@/lib/insights";
import { formatMoney } from "@/lib/money";
import { formatMargin, localDate, type DateRange } from "@/lib/reports";
import { cn } from "@/lib/utils";

type Export = (rows: string[][]) => void;

export function Chips<T extends number | string>({
  label,
  value,
  options,
  onChange,
  format,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  format: (v: T) => string;
}) {
  return (
    <div className="flex items-center gap-2 text-sm" role="radiogroup" aria-label={label}>
      <span className="text-muted-foreground">{label}</span>
      {options.map((o) => (
        <button
          key={String(o)}
          type="button"
          role="radio"
          aria-checked={value === o}
          onClick={() => onChange(o)}
          className={cn(
            "h-10 rounded-full border px-3 font-medium",
            value === o ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
          )}
        >
          {format(o)}
        </button>
      ))}
    </div>
  );
}

// ---------- Reorder (everyone) ----------

export function ReorderReport({ onExport }: { onExport: Export }) {
  const [coverDays, setCoverDays] = useState(DEFAULT_REORDER.coverDays);
  const { data: rows = [], isLoading, error } = useQuery({ queryKey: ["reports", "reorder"], queryFn: () => reorderData(), staleTime: 0 });
  const groups = reorderList(rows, localDate(new Date()), { ...DEFAULT_REORDER, coverDays });
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Speed is from the last {DEFAULT_REORDER.windowDays} days of sales. Orders allow {DEFAULT_REORDER.leadDays} days for delivery, then cover
        the days chosen. Products at or below their low-stock alert are always listed.
      </p>
      <ReportTable
        loading={isLoading}
        error={error}
        empty={groups.length === 0}
        emptyText="Nothing needs ordering."
        onExport={() => onExport(reorderCsvRows(groups))}
        toolbar={<Chips label="Order for" value={coverDays} options={[7, 14, 30] as const} onChange={setCoverDays} format={(d) => `${d} days`} />}
        head={
          <TableRow>
            <TableHead>Product</TableHead>
            <TableHead className="text-right">In stock</TableHead>
            <TableHead className="text-right">Selling</TableHead>
            <TableHead className="text-right">Days left</TableHead>
            <TableHead className="text-right">Order</TableHead>
          </TableRow>
        }
      >
        {groups.map((g) => (
          <Fragment key={g.supplier ?? "none"}>
            <TableRow className="bg-muted/60 hover:bg-muted/60">
              <TableCell colSpan={4} className="font-semibold">
                {g.supplier ?? "No supplier"}
              </TableCell>
              <TableCell className={cn(R, "font-semibold")}>{g.units}</TableCell>
            </TableRow>
            {g.items.map((i) => (
              <TableRow key={i.id}>
                <TableCell className="font-medium">
                  {i.name}
                  {i.stock_qty <= 0 && (
                    <Badge variant="destructive" className="ml-2">
                      Out
                    </Badge>
                  )}
                </TableCell>
                <TableCell className={R}>{i.stock_qty}</TableCell>
                <TableCell className={cn(R, "text-sm")}>{formatSpeed(i.perDay)}</TableCell>
                <TableCell className={cn(R, i.daysLeft !== null && i.daysLeft <= DEFAULT_REORDER.leadDays && "font-semibold text-destructive")}>
                  {i.daysLeft ?? "—"}
                </TableCell>
                <TableCell className={cn(R, "font-semibold")}>{i.suggested}</TableCell>
              </TableRow>
            ))}
          </Fragment>
        ))}
      </ReportTable>
    </div>
  );
}

// ---------- Products: ABC and margin (admin) ----------

const ABC_STYLE: Record<AbcClass, string> = {
  A: "bg-green-100 text-green-800",
  B: "bg-sky-100 text-sky-800",
  C: "bg-muted text-muted-foreground",
};

export function ProductsReport({ range, onExport }: { range: DateRange; onExport: Export }) {
  const currency = useCurrency();
  const money = (c: number) => formatMoney(c, currency);
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["reports", "performance", range],
    queryFn: () => productPerformance(range.from, range.to),
    staleTime: 0,
  });
  const items = abcAnalysis(rows);
  const count = (c: AbcClass) => items.filter((i) => i.abc === c).length;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        <Abc c="A" /> products make 80% of the profit ({count("A")}), <Abc c="B" /> the next 15% ({count("B")}), <Abc c="C" /> the rest (
        {count("C")}). Revenue is after discounts and returns, without tax.
      </p>
      <ReportTable
        loading={isLoading}
        error={error}
        empty={items.length === 0}
        onExport={() => onExport(abcCsvRows(items))}
        head={
          <TableRow>
            <TableHead className="w-12" />
            <TableHead>Product</TableHead>
            <TableHead className="text-right">Sold</TableHead>
            <TableHead className="text-right">Revenue</TableHead>
            <TableHead className="text-right">Profit</TableHead>
            <TableHead className="text-right">Margin</TableHead>
            <TableHead className="text-right">Share</TableHead>
          </TableRow>
        }
      >
        {items.map((i) => (
          <TableRow key={i.productId}>
            <TableCell>
              <Abc c={i.abc} />
            </TableCell>
            <TableCell className="font-medium">
              {i.name}
              {i.category && <span className="block text-xs font-normal text-muted-foreground">{i.category}</span>}
            </TableCell>
            <TableCell className={R}>{i.qtySold}</TableCell>
            <TableCell className={R}>{money(i.revenue)}</TableCell>
            <TableCell className={cn(R, "font-semibold", i.profit < 0 && "text-destructive")}>{money(i.profit)}</TableCell>
            <TableCell className={cn(R, i.marginBp !== null && i.marginBp < 1000 && "text-amber-700")}>{formatMargin(i.marginBp)}</TableCell>
            <TableCell className={R}>{i.shareBp > 0 ? formatMargin(i.shareBp) : "—"}</TableCell>
          </TableRow>
        ))}
      </ReportTable>
    </div>
  );
}

function Abc({ c }: { c: AbcClass }): ReactNode {
  return <span className={cn("inline-flex size-7 items-center justify-center rounded-md text-sm font-bold", ABC_STYLE[c])}>{c}</span>;
}

// ---------- Dead stock (admin) ----------

const IDLE_CHOICES = [30, 60, 90] as const;

export function DeadStockReport({ onExport }: { onExport: Export }) {
  const currency = useCurrency();
  const money = (c: number) => formatMoney(c, currency);
  const [days, setDays] = useState<(typeof IDLE_CHOICES)[number]>(60);
  const today = localDate(new Date());
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["reports", "performance", "dead", today],
    // The last sale date is all-time; the range only matters for profit columns, not used here.
    queryFn: () => productPerformance(today, today),
    staleTime: 0,
  });
  const items = deadStock(rows, today, days);
  const tiedUp = items.reduce((t, i) => t + i.tiedUp, 0);
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Products in stock with no sale for {days} days or more: <strong className="text-foreground">{money(tiedUp)}</strong> tied up at cost
        in {items.length} {items.length === 1 ? "product" : "products"}. Consider a discount, a bundle, or not reordering them.
      </p>
      <ReportTable
        loading={isLoading}
        error={error}
        empty={items.length === 0}
        emptyText={`Every product in stock has sold in the last ${days} days.`}
        onExport={() => onExport(deadStockCsvRows(items))}
        toolbar={<Chips label="No sale for" value={days} options={IDLE_CHOICES} onChange={setDays} format={(d) => `${d} days`} />}
        head={
          <TableRow>
            <TableHead>Product</TableHead>
            <TableHead className="text-right">In stock</TableHead>
            <TableHead className="text-right">Tied up</TableHead>
            <TableHead className="text-right">Last sold</TableHead>
            <TableHead className="text-right">Days</TableHead>
          </TableRow>
        }
      >
        {items.map((i) => (
          <TableRow key={i.productId}>
            <TableCell className="font-medium">
              {i.name}
              {!i.isActive && (
                <Badge variant="secondary" className="ml-2">
                  Inactive
                </Badge>
              )}
            </TableCell>
            <TableCell className={R}>{i.stockQty}</TableCell>
            <TableCell className={cn(R, "font-semibold")}>{money(i.tiedUp)}</TableCell>
            <TableCell className={R}>{i.neverSold ? "Never" : i.lastSoldAt?.slice(0, 10)}</TableCell>
            <TableCell className={R}>{i.idleDays}</TableCell>
          </TableRow>
        ))}
      </ReportTable>
    </div>
  );
}
