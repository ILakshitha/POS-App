import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorBox } from "@/components/FormField";
import { RangePicker } from "@/components/reports/RangePicker";
import { useCurrency } from "@/hooks/useCatalog";
import { can } from "@/lib/auth";
import { toCsv } from "@/lib/csv";
import { formatMoney } from "@/lib/money";
import {
  bestSellers,
  bestSellersCsvRows,
  csvFileName,
  formatMargin,
  lowStock,
  lowStockCsvRows,
  profitCsvRows,
  profitReport,
  rangeError,
  rangeFor,
  salesByDay,
  salesCsvRows,
  saveCsv,
  totalProfit,
  totalSalesDays,
  type DateRange,
  type RangePreset,
} from "@/lib/reports";
import { useCurrentUser } from "@/stores/authStore";
import { cn } from "@/lib/utils";

type Tab = "sales" | "best" | "low" | "profit";
type Notice = { tone: "ok" | "error"; text: string } | null;

export default function ReportsPage() {
  const user = useCurrentUser();
  const admin = can(user, "seeCost");
  const [tab, setTab] = useState<Tab>("sales");
  const [range, setRange] = useState<DateRange>(() => rangeFor("7days", new Date()));
  const [preset, setPreset] = useState<RangePreset | null>("7days");
  const [notice, setNotice] = useState<Notice>(null);
  const badRange = rangeError(range);

  const tabs: { tab: Tab; label: string }[] = [
    { tab: "sales", label: "Sales by day" },
    { tab: "best", label: "Best sellers" },
    { tab: "low", label: "Low stock" },
    ...(admin ? [{ tab: "profit" as Tab, label: "Profit" }] : []),
  ];

  async function exportCsv(name: string, rows: string[][], withRange: boolean) {
    try {
      const path = await saveCsv(csvFileName(name, withRange ? range : null), toCsv(rows));
      setNotice({ tone: "ok", text: `Saved to ${path}` });
    } catch (e) {
      setNotice({ tone: "error", text: `Could not save: ${String(e)}` });
    }
  }

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Reports</h1>
      <TodayCards admin={admin} />

      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" className="flex rounded-lg border p-1">
          {tabs.map((t) => (
            <button
              key={t.tab}
              role="tab"
              aria-selected={tab === t.tab}
              onClick={() => {
                setTab(t.tab);
                setNotice(null);
              }}
              className={cn("h-10 rounded-md px-4 text-base font-medium", tab === t.tab ? "bg-primary text-primary-foreground" : "active:bg-muted")}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab !== "low" && (
          <RangePicker
            range={range}
            preset={preset}
            onChange={(r, p) => {
              setRange(r);
              setPreset(p);
            }}
          />
        )}
      </div>
      {notice && (
        <p role="status" className={cn("text-sm break-all", notice.tone === "error" ? "text-destructive" : "text-green-700")}>
          {notice.text}
        </p>
      )}
      {tab !== "low" && badRange ? (
        <ErrorBox>{badRange}</ErrorBox>
      ) : (
        <>
          {tab === "sales" && <SalesByDay range={range} onExport={(rows) => exportCsv("sales", rows, true)} />}
          {tab === "best" && <BestSellers range={range} onExport={(rows) => exportCsv("best-sellers", rows, true)} />}
          {tab === "low" && <LowStock onExport={(rows) => exportCsv("low-stock", rows, false)} />}
          {tab === "profit" && admin && <Profit range={range} onExport={(rows) => exportCsv("profit", rows, true)} />}
        </>
      )}
    </div>
  );
}

function TodayCards({ admin }: { admin: boolean }) {
  const currency = useCurrency();
  const today = rangeFor("today", new Date());
  const { data: days } = useQuery({ queryKey: ["reports", "sales", today], queryFn: () => salesByDay(today), staleTime: 0 });
  const { data: profit } = useQuery({
    queryKey: ["reports", "profit", today],
    queryFn: () => profitReport(today),
    enabled: admin,
    staleTime: 0,
  });
  const { data: low } = useQuery({ queryKey: ["reports", "low"], queryFn: lowStock, staleTime: 0 });
  const t = totalSalesDays(days ?? []);
  const p = totalProfit(profit ?? []);
  const money = (c: number) => formatMoney(c, currency);

  return (
    <div className={cn("grid gap-3", admin ? "grid-cols-5" : "grid-cols-4")}>
      <Card label="Today's sales" value={money(t.net)} hint={t.refunds > 0 ? `${money(t.sales)} less ${money(t.refunds)} refunds` : undefined} />
      <Card label="Bills today" value={String(t.saleCount)} />
      <Card label="Cash taken today" value={money(t.cash)} hint={`Card ${money(t.card)}`} />
      {admin && <Card label="Profit today" value={money(p.profit)} hint={`Margin ${formatMargin(p.marginBp)}`} />}
      <Card label="To reorder" value={String(low?.length ?? 0)} hint="products at or below their alert" tone={low && low.length > 0 ? "warn" : undefined} />
    </div>
  );
}

function Card({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "warn" }) {
  return (
    <div className={cn("rounded-xl border p-4", tone === "warn" && "border-amber-300 bg-amber-50")}>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="truncate text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function ReportTable({
  head,
  children,
  foot,
  empty,
  onExport,
  loading,
  error,
}: {
  head: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  empty: boolean;
  onExport: () => void;
  loading: boolean;
  error: unknown;
}) {
  if (error) return <ErrorBox>Could not load the report: {String(error)}</ErrorBox>;
  if (loading) return <p className="text-muted-foreground">Loading…</p>;
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button variant="outline" className="h-10 px-4 text-sm" onClick={onExport} disabled={empty}>
          <Download /> Export CSV
        </Button>
      </div>
      {empty ? (
        <p className="py-10 text-center text-muted-foreground">Nothing to show for these dates.</p>
      ) : (
        <div className="rounded-lg border">
          <Table className="text-base">
            <TableHeader>{head}</TableHeader>
            <TableBody>{children}</TableBody>
            {foot && <TableFooter>{foot}</TableFooter>}
          </Table>
        </div>
      )}
    </div>
  );
}

const R = "text-right tabular-nums";

function SalesByDay({ range, onExport }: { range: DateRange; onExport: (rows: string[][]) => void }) {
  const currency = useCurrency();
  const { data: days = [], isLoading, error } = useQuery({ queryKey: ["reports", "sales", range], queryFn: () => salesByDay(range), staleTime: 0 });
  const money = (c: number) => formatMoney(c, currency);
  const t = totalSalesDays(days);
  const row = (d: typeof t) => (
    <>
      <TableCell>{d.day}</TableCell>
      <TableCell className={R}>{d.saleCount}</TableCell>
      <TableCell className={R}>{money(d.sales)}</TableCell>
      <TableCell className={R}>{money(d.cash)}</TableCell>
      <TableCell className={R}>{money(d.card)}</TableCell>
      <TableCell className={R}>{d.refunds > 0 ? `−${money(d.refunds)}` : "—"}</TableCell>
      <TableCell className={cn(R, "font-semibold")}>{money(d.net)}</TableCell>
    </>
  );
  return (
    <ReportTable
      loading={isLoading}
      error={error}
      empty={days.length === 0}
      onExport={() => onExport(salesCsvRows(days))}
      head={
        <TableRow>
          <TableHead>Date</TableHead>
          <TableHead className="text-right">Bills</TableHead>
          <TableHead className="text-right">Sales</TableHead>
          <TableHead className="text-right">Cash</TableHead>
          <TableHead className="text-right">Card</TableHead>
          <TableHead className="text-right">Refunds</TableHead>
          <TableHead className="text-right">Net</TableHead>
        </TableRow>
      }
      foot={<TableRow className="font-semibold">{row(t)}</TableRow>}
    >
      {[...days].reverse().map((d) => (
        <TableRow key={d.day}>{row(d)}</TableRow>
      ))}
    </ReportTable>
  );
}

function BestSellers({ range, onExport }: { range: DateRange; onExport: (rows: string[][]) => void }) {
  const currency = useCurrency();
  const { data: items = [], isLoading, error } = useQuery({ queryKey: ["reports", "best", range], queryFn: () => bestSellers(range), staleTime: 0 });
  return (
    <ReportTable
      loading={isLoading}
      error={error}
      empty={items.length === 0}
      onExport={() => onExport(bestSellersCsvRows(items))}
      head={
        <TableRow>
          <TableHead className="w-12">#</TableHead>
          <TableHead>Product</TableHead>
          <TableHead>Barcode</TableHead>
          <TableHead className="text-right">Units sold</TableHead>
          <TableHead className="text-right">Sales</TableHead>
        </TableRow>
      }
    >
      {items.map((b, i) => (
        <TableRow key={b.product_id}>
          <TableCell className="text-muted-foreground">{i + 1}</TableCell>
          <TableCell className="font-medium">{b.name}</TableCell>
          <TableCell className="font-mono text-sm">{b.barcode ?? "—"}</TableCell>
          <TableCell className={R}>{b.qty}</TableCell>
          <TableCell className={R}>{formatMoney(b.amount, currency)}</TableCell>
        </TableRow>
      ))}
    </ReportTable>
  );
}

function LowStock({ onExport }: { onExport: (rows: string[][]) => void }) {
  const { data: items = [], isLoading, error } = useQuery({ queryKey: ["reports", "low"], queryFn: lowStock, staleTime: 0 });
  return (
    <ReportTable
      loading={isLoading}
      error={error}
      empty={items.length === 0}
      onExport={() => onExport(lowStockCsvRows(items))}
      head={
        <TableRow>
          <TableHead>Product</TableHead>
          <TableHead>Category</TableHead>
          <TableHead className="text-right">In stock</TableHead>
          <TableHead className="text-right">Alert at</TableHead>
          <TableHead className="text-right">Sold in 30 days</TableHead>
        </TableRow>
      }
    >
      {items.map((p) => (
        <TableRow key={p.id}>
          <TableCell className="font-medium">
            {p.name}
            {p.stock_qty <= 0 && (
              <Badge variant="destructive" className="ml-2">
                Out
              </Badge>
            )}
          </TableCell>
          <TableCell>{p.category_name ?? "—"}</TableCell>
          <TableCell className={R}>{p.stock_qty}</TableCell>
          <TableCell className={R}>{p.low_stock_at}</TableCell>
          <TableCell className={R}>{p.sold_30d}</TableCell>
        </TableRow>
      ))}
    </ReportTable>
  );
}

function Profit({ range, onExport }: { range: DateRange; onExport: (rows: string[][]) => void }) {
  const currency = useCurrency();
  const { data: days = [], isLoading, error } = useQuery({ queryKey: ["reports", "profit", range], queryFn: () => profitReport(range), staleTime: 0 });
  const money = (c: number) => formatMoney(c, currency);
  const t = totalProfit(days);
  const row = (d: typeof t) => (
    <>
      <TableCell>{d.day}</TableCell>
      <TableCell className={R}>{d.saleCount}</TableCell>
      <TableCell className={R}>{money(d.revenue)}</TableCell>
      <TableCell className={R}>{money(d.cost)}</TableCell>
      <TableCell className={cn(R, "font-semibold", d.profit < 0 && "text-destructive")}>{money(d.profit)}</TableCell>
      <TableCell className={R}>{formatMargin(d.marginBp)}</TableCell>
    </>
  );
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Revenue is after discounts and refunds, without tax. Cost uses each item's cost price when it was sold.
      </p>
      <ReportTable
        loading={isLoading}
        error={error}
        empty={days.length === 0}
        onExport={() => onExport(profitCsvRows(days))}
        head={
          <TableRow>
            <TableHead>Date</TableHead>
            <TableHead className="text-right">Bills</TableHead>
            <TableHead className="text-right">Revenue</TableHead>
            <TableHead className="text-right">Cost</TableHead>
            <TableHead className="text-right">Profit</TableHead>
            <TableHead className="text-right">Margin</TableHead>
          </TableRow>
        }
        foot={<TableRow className="font-semibold">{row(t)}</TableRow>}
      >
        {[...days].reverse().map((d) => (
          <TableRow key={d.day}>{row(d)}</TableRow>
        ))}
      </ReportTable>
    </div>
  );
}
