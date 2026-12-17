import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorBox, touchInput } from "@/components/FormField";
import { RangePicker } from "@/components/reports/RangePicker";
import { SaleDetailDialog } from "@/components/history/SaleDetailDialog";
import { useCurrency } from "@/hooks/useCatalog";
import { listSales, SALE_LIST_LIMIT, saleStateLabel } from "@/lib/history";
import { formatMoney } from "@/lib/money";
import { rangeError, rangeFor, type DateRange, type RangePreset } from "@/lib/reports";
import { shortDateTime } from "@/lib/shift";
import { cn } from "@/lib/utils";

/** Past sales: search by invoice number or pick dates, then open one to reprint, refund or void. */
export default function HistoryPage() {
  const currency = useCurrency();
  const [range, setRange] = useState<DateRange>(() => rangeFor("today", new Date()));
  const [preset, setPreset] = useState<RangePreset | null>("today");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const badRange = rangeError(range);

  const { data: sales = [], isLoading, error } = useQuery({
    queryKey: ["sales", "list", range, search.trim()],
    queryFn: () => listSales(range, search),
    enabled: !badRange || search.trim() !== "",
    staleTime: 0,
  });

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Sales history</h1>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search by invoice number"
            placeholder="Invoice number, e.g. 0012"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${touchInput} pl-10`}
          />
        </div>
        <div className={cn(search.trim() && "pointer-events-none opacity-40")}>
          <RangePicker
            range={range}
            preset={preset}
            presets={["today", "yesterday", "7days", "30days"]}
            onChange={(r, p) => {
              setRange(r);
              setPreset(p);
            }}
          />
        </div>
      </div>
      {search.trim() && <p className="text-sm text-muted-foreground">Searching all dates.</p>}
      {!search.trim() && badRange && <ErrorBox>{badRange}</ErrorBox>}
      {error && <ErrorBox>Could not load sales: {String(error)}</ErrorBox>}

      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : sales.length === 0 ? (
        <p className="py-10 text-center text-muted-foreground">No sales found.</p>
      ) : (
        <div className="rounded-lg border">
          <Table className="text-base">
            <TableHeader>
              <TableRow>
                <TableHead>Invoice</TableHead>
                <TableHead>Time</TableHead>
                <TableHead>Cashier</TableHead>
                <TableHead className="text-right">Items</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sales.map((s) => {
                const label = saleStateLabel(s.status, s.refunded);
                return (
                  <TableRow
                    key={s.id}
                    onClick={() => setOpenId(s.id)}
                    className={cn("h-12 cursor-pointer active:bg-muted", s.status === "voided" && "text-muted-foreground")}
                  >
                    <TableCell className={cn("font-mono text-sm", s.status === "voided" && "line-through")}>{s.invoice_no}</TableCell>
                    <TableCell>{shortDateTime(s.created_at)}</TableCell>
                    <TableCell>{s.cashier}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.item_count}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(s.grand_total, currency)}</TableCell>
                    <TableCell>
                      {label && <Badge variant={s.status === "voided" ? "destructive" : "outline"}>{label}</Badge>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {sales.length >= SALE_LIST_LIMIT && (
        <p className="text-sm text-muted-foreground">Showing the latest {SALE_LIST_LIMIT} sales. Pick fewer days to see the rest.</p>
      )}

      <SaleDetailDialog saleId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
