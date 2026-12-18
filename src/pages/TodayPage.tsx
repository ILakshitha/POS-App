import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { ArrowRight, BookUser, PackageX, Truck } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCurrency } from "@/hooks/useCatalog";
import { useSettings } from "@/hooks/useSettings";
import { can } from "@/lib/auth";
import { agingByCustomer, ledgerOfDebtors, listCustomers, parseReminderDays, reminderDue } from "@/lib/credit";
import {
  addDays,
  averageBill,
  changeBp,
  dayFigures,
  deadStock,
  formatChange,
  productPerformance,
  reorderData,
  reorderList,
} from "@/lib/insights";
import { formatMoney } from "@/lib/money";
import { bestSellers, localDate, profitReport, totalProfit } from "@/lib/reports";
import { useCurrentUser } from "@/stores/authStore";
import { cn } from "@/lib/utils";

const DEAD_DAYS = 60;

export default function TodayPage() {
  const user = useCurrentUser();
  const admin = can(user, "seeCost");
  const currency = useCurrency();
  const money = (c: number) => formatMoney(c, currency);
  const navigate = useNavigate();
  const today = localDate(new Date());
  const lastWeek = addDays(today, -7);
  const weekday = new Date().toLocaleDateString("en-GB", { weekday: "long" });
  const fresh = { staleTime: 0, refetchInterval: 60_000 };

  const now = useQuery({ queryKey: ["today", "figures", today], queryFn: () => dayFigures(today), ...fresh });
  const before = useQuery({ queryKey: ["today", "figures", lastWeek], queryFn: () => dayFigures(lastWeek), staleTime: 0 });
  const profitNow = useQuery({
    queryKey: ["today", "profit", today],
    queryFn: () => profitReport({ from: today, to: today }),
    enabled: admin,
    ...fresh,
  });
  const profitBefore = useQuery({
    queryKey: ["today", "profit", lastWeek],
    queryFn: () => profitReport({ from: lastWeek, to: lastWeek }),
    enabled: admin,
    staleTime: 0,
  });
  const top = useQuery({ queryKey: ["today", "top", today], queryFn: () => bestSellers({ from: today, to: today }, 5), ...fresh });
  const reorder = useQuery({ queryKey: ["reports", "reorder"], queryFn: () => reorderData(), staleTime: 0 });
  const customers = useQuery({ queryKey: ["customers", "list", "", false], queryFn: () => listCustomers(""), staleTime: 0 });
  const debtors = useQuery({ queryKey: ["customers", "debtors"], queryFn: ledgerOfDebtors, staleTime: 0 });
  const { data: settings } = useSettings();
  const performance = useQuery({
    queryKey: ["reports", "performance", "dead", today],
    queryFn: () => productPerformance(today, today),
    enabled: admin,
    staleTime: 0,
  });

  const n = now.data;
  const b = before.data;
  const pNow = totalProfit(profitNow.data ?? []).profit;
  const pBefore = totalProfit(profitBefore.data ?? []).profit;
  const reorderGroups = reorderList(reorder.data ?? [], today);
  const reorderCount = reorderGroups.reduce((t, g) => t + g.items.length, 0);
  const owed = (customers.data ?? []).reduce((t, c) => t + Math.max(c.balance, 0), 0);
  const aging = agingByCustomer(debtors.data ?? [], today);
  const reminderDays = parseReminderDays(settings?.credit_reminder_days);
  const remindersDue = [...aging.values()].filter((a) => reminderDue(a, reminderDays)).length;
  const dead = deadStock(performance.data ?? [], today, DEAD_DAYS);
  const tiedUp = dead.reduce((t, d) => t + d.tiedUp, 0);

  return (
    <div className="space-y-5">
      <div className="flex items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Today</h1>
        <p className="text-muted-foreground">
          {new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })} · compared with last {weekday}
        </p>
      </div>

      <div className={cn("grid gap-3", admin ? "grid-cols-4" : "grid-cols-3")}>
        <Figure label="Sales" value={n ? money(n.sales) : "…"} was={b ? money(b.sales) : "…"} change={n && b ? changeBp(n.sales, b.sales) : null}>
          {n && n.refunds > 0 && <span className="text-xs text-muted-foreground">Refunds {money(n.refunds)}</span>}
        </Figure>
        <Figure label="Bills" value={n ? String(n.saleCount) : "…"} was={b ? String(b.saleCount) : "…"} change={n && b ? changeBp(n.saleCount, b.saleCount) : null} />
        <Figure
          label="Average bill"
          value={n ? money(averageBill(n)) : "…"}
          was={b ? money(averageBill(b)) : "…"}
          change={n && b ? changeBp(averageBill(n), averageBill(b)) : null}
        />
        {admin && (
          <Figure
            label="Profit"
            value={profitNow.data ? money(pNow) : "…"}
            was={profitBefore.data ? money(pBefore) : "…"}
            change={profitNow.data && profitBefore.data ? changeBp(pNow, pBefore) : null}
          />
        )}
      </div>

      <div className={cn("grid gap-3", admin ? "grid-cols-3" : "grid-cols-2")}>
        <Attention
          icon={<Truck />}
          title={reorderCount === 0 ? "Nothing to reorder" : `${reorderCount} ${reorderCount === 1 ? "product" : "products"} to reorder`}
          text={
            reorderGroups.length > 0
              ? `From ${reorderGroups.length} ${reorderGroups.length === 1 ? "supplier" : "suppliers"}, by how fast they sell`
              : "Stock covers the next two weeks of sales"
          }
          warn={reorderCount > 0}
          onClick={() => navigate("/reports", { state: { tab: "reorder" } })}
        />
        <Attention
          icon={<BookUser />}
          title={`${money(owed)} owed on credit`}
          text={remindersDue > 0 ? `${remindersDue} ${remindersDue === 1 ? "customer" : "customers"} due a reminder` : "No reminders due"}
          warn={remindersDue > 0}
          onClick={() => navigate("/credit")}
        />
        {admin && (
          <Attention
            icon={<PackageX />}
            title={`${money(tiedUp)} in dead stock`}
            text={`${dead.length} ${dead.length === 1 ? "product" : "products"} not sold in ${DEAD_DAYS} days`}
            warn={tiedUp > 0}
            onClick={() => navigate("/reports", { state: { tab: "dead" } })}
          />
        )}
      </div>

      <section className="rounded-xl border p-4">
        <h2 className="mb-2 text-lg font-semibold">Best sellers today</h2>
        {top.error ? (
          <p className="text-destructive">Could not load: {String(top.error)}</p>
        ) : top.isLoading ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : (top.data ?? []).length === 0 ? (
          <p className="text-muted-foreground">No sales yet today.</p>
        ) : (
          <Table className="text-base">
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">Units</TableHead>
                <TableHead className="text-right">Sales</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(top.data ?? []).map((p) => (
                <TableRow key={p.product_id}>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{p.qty}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(p.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}

function Figure({ label, value, was, change, children }: { label: string; value: string; was: string; change: number | null; children?: ReactNode }) {
  return (
    <div className="rounded-xl border p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-3xl font-semibold tabular-nums">{value}</p>
      <p className="text-sm tabular-nums">
        <span className={cn("font-semibold", change === null ? "text-muted-foreground" : change >= 0 ? "text-green-700" : "text-destructive")}>
          {formatChange(change)}
        </span>{" "}
        <span className="text-muted-foreground">vs {was}</span>
      </p>
      {children}
    </div>
  );
}

function Attention({ icon, title, text, warn, onClick }: { icon: ReactNode; title: string; text: string; warn: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex min-h-20 items-center gap-3 rounded-xl border p-4 text-left active:bg-muted [&_svg]:size-6 [&_svg]:shrink-0",
        warn && "border-amber-300 bg-amber-50",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-muted-foreground">{text}</span>
      </span>
      <ArrowRight className="text-muted-foreground" />
    </button>
  );
}
