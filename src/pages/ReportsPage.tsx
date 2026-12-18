import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { TableCell, TableHead, TableRow } from "@/components/ui/table";
import { ErrorBox } from "@/components/FormField";
import { RangePicker } from "@/components/reports/RangePicker";
import { R, ReportTable } from "@/components/reports/ReportTable";
import { DeadStockReport, ProductsReport, ReorderReport } from "@/components/reports/InsightReports";
import { useCurrency } from "@/hooks/useCatalog";
import { can } from "@/lib/auth";
import { toCsv } from "@/lib/csv";
import { formatMoney } from "@/lib/money";
import {
  bestSellers,
  bestSellersCsvRows,
  csvFileName,
  formatMargin,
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

type Tab = "sales" | "best" | "reorder" | "profit" | "products" | "dead";
type Notice = { tone: "ok" | "error"; text: string } | null;

export default function ReportsPage() {
  const user = useCurrentUser();
  const admin = can(user, "seeCost");
  // The Today page can open a tab directly.
  const asked = (useLocation().state as { tab?: Tab } | null)?.tab;
  const [tab, setTab] = useState<Tab>(asked && (admin || asked === "reorder") ? asked : "sales");
  const [range, setRange] = useState<DateRange>(() => rangeFor("7days", new Date()));
  const [preset, setPreset] = useState<RangePreset | null>("7days");
  const [notice, setNotice] = useState<Notice>(null);
  const badRange = rangeError(range);

  const tabs: { tab: Tab; label: string }[] = [
    { tab: "sales", label: "Sales by day" },
    { tab: "best", label: "Best sellers" },
    { tab: "reorder", label: "Reorder" },
    ...(admin
      ? [
          { tab: "profit" as Tab, label: "Profit" },
          { tab: "products" as Tab, label: "Products" },
          { tab: "dead" as Tab, label: "Dead stock" },
        ]
      : []),
  ];
  const usesRange = tab === "sales" || tab === "best" || tab === "profit" || tab === "products";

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
        {usesRange && (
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
      {usesRange && badRange ? (
        <ErrorBox>{badRange}</ErrorBox>
      ) : (
        <>
          {tab === "sales" && <SalesByDay range={range} onExport={(rows) => exportCsv("sales", rows, true)} />}
          {tab === "best" && <BestSellers range={range} onExport={(rows) => exportCsv("best-sellers", rows, true)} />}
          {tab === "reorder" && <ReorderReport onExport={(rows) => exportCsv("reorder", rows, false)} />}
          {tab === "profit" && admin && <Profit range={range} onExport={(rows) => exportCsv("profit", rows, true)} />}
          {tab === "products" && admin && <ProductsReport range={range} onExport={(rows) => exportCsv("products", rows, true)} />}
          {tab === "dead" && admin && <DeadStockReport onExport={(rows) => exportCsv("dead-stock", rows, false)} />}
        </>
      )}
    </div>
  );
}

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
      <TableCell className={R}>{money(d.credit)}</TableCell>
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
          <TableHead className="text-right">On account</TableHead>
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
