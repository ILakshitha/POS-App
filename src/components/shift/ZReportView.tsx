import { formatMoney } from "@/lib/money";
import { cashCheck, shortDateTime, type ShiftSummary } from "@/lib/shift";
import { cn } from "@/lib/utils";

/** A closed shift's figures, as on the printed Z-report. */
export function ZReportView({ z, currency }: { z: ShiftSummary; currency: string }) {
  const money = (c: number) => formatMoney(c, currency);
  const check = z.countedCash === null ? null : cashCheck(z.expectedCash, z.countedCash);

  return (
    <div className="space-y-4 text-base">
      {check && (
        <div
          className={cn(
            "rounded-xl p-4 text-center",
            check.kind === "exact" ? "bg-green-50 text-green-800" : check.kind === "over" ? "bg-amber-50 text-amber-900" : "bg-destructive/10 text-destructive",
          )}
        >
          <p className="text-sm font-medium">
            {check.kind === "exact" ? "Cash matches" : check.kind === "over" ? "Cash over" : "Cash short"}
          </p>
          <p className="text-3xl font-bold tabular-nums">{money(check.amount)}</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-x-8 gap-y-4">
        <Section title="Cash drawer">
          <Row label="Opening cash" value={money(z.openingCash)} />
          <Row label="Cash sales" value={money(z.cashSales)} />
          {z.accountCashReceived > 0 && <Row label="Paid on accounts" value={money(z.accountCashReceived)} />}
          {z.cashRefunds > 0 && <Row label="Cash refunds" value={`−${money(z.cashRefunds)}`} />}
          <Row label="Expected" value={money(z.expectedCash)} strong />
          {z.countedCash !== null && <Row label="Counted" value={money(z.countedCash)} strong />}
        </Section>
        <Section title="Sales">
          <Row label="Sales" value={String(z.saleCount)} />
          {z.billDiscounts > 0 && <Row label="Bill discounts" value={`−${money(z.billDiscounts)}`} />}
          {z.tax > 0 && <Row label="Tax" value={money(z.tax)} />}
          <Row label="Total sales" value={money(z.totalSales)} strong />
          <Row label="Card" value={money(z.cardSales)} />
          {z.creditSales > 0 && <Row label="On account" value={money(z.creditSales)} />}
          {z.accountCardReceived > 0 && <Row label="Paid on accounts by card" value={money(z.accountCardReceived)} />}
          {z.voidCount > 0 && <Row label="Voided sales" value={String(z.voidCount)} />}
          {z.refundCount > 0 && (
            <Row label={`Refunds (${z.refundCount})`} value={`−${money(z.cashRefunds + z.cardRefunds + z.creditRefunds)}`} />
          )}
        </Section>
      </div>

      <p className="text-sm text-muted-foreground">
        Shift #{z.shiftId} · opened {shortDateTime(z.openedAt)} by {z.openedBy}
        {z.closedAt && ` · closed ${shortDateTime(z.closedAt)}${z.closedBy ? ` by ${z.closedBy}` : ""}`}
      </p>
      {z.note && <p className="text-sm">Note: {z.note}</p>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-muted-foreground uppercase">{title}</h3>
      <dl className="divide-y">{children}</dl>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("flex justify-between py-1.5", strong && "font-semibold")}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
