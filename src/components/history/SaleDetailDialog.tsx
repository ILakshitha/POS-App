import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Minus, Plus, Printer, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorBox } from "@/components/FormField";
import { useCurrency } from "@/hooks/useCatalog";
import { useCurrentShift } from "@/hooks/useShift";
import { can } from "@/lib/auth";
import {
  cashKept,
  getSaleDetail,
  refundInputs,
  refundMethods,
  refundSale,
  saleStateLabel,
  voidSale,
  type RefundMethod,
  type SaleDetail,
} from "@/lib/history";
import { formatMoney } from "@/lib/money";
import { printReceipt } from "@/lib/printing";
import { splitRefund } from "@/lib/refund";
import { shortDateTime } from "@/lib/shift";
import { useCurrentUser } from "@/stores/authStore";
import { cn } from "@/lib/utils";

type Mode = "view" | "refund" | "void";
type Notice = { tone: "ok" | "error"; text: string } | null;

const REFUND_LABEL: Record<RefundMethod, string> = { cash: "Cash", card: "Card", credit: "Off account" };
const METHOD_LABEL: Record<string, string> = { cash: "Cash", card: "Card", credit: "On credit", bank_transfer: "Bank transfer" };

export function SaleDetailDialog({ saleId, onClose }: { saleId: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const currency = useCurrency();
  const user = useCurrentUser();
  const admin = can(user, "voidSales");
  const { data: shift } = useCurrentShift();
  const { data: sale, error, refetch } = useQuery({
    queryKey: ["sales", "detail", saleId],
    queryFn: () => getSaleDetail(saleId!),
    enabled: saleId !== null,
    staleTime: 0,
  });
  const [mode, setMode] = useState<Mode>("view");
  const [notice, setNotice] = useState<Notice>(null);

  useEffect(() => {
    setMode("view");
    setNotice(null);
  }, [saleId]);

  const money = (c: number) => formatMoney(c, currency);

  async function reprint() {
    if (!sale) return;
    try {
      await printReceipt(sale.id, true);
      setNotice({ tone: "ok", text: "Receipt reprinted." });
    } catch (e) {
      setNotice({ tone: "error", text: String(e) });
    }
  }

  async function done(text: string) {
    setMode("view");
    setNotice({ tone: "ok", text });
    await refetch();
    // Lists, stock and shift figures all changed.
    void qc.invalidateQueries({ queryKey: ["sales", "list"] });
    void qc.invalidateQueries({ queryKey: ["products"] });
    void qc.invalidateQueries({ queryKey: ["shift"] });
    void qc.invalidateQueries({ queryKey: ["reports"] });
  }

  const refundedTotal = sale ? sale.refunds.reduce((s, r) => s + r.amount, 0) : 0;
  const label = sale ? saleStateLabel(sale.status, refundedTotal) : null;
  const canRefund = admin && sale?.status === "completed";
  const canVoid = admin && sale?.status === "completed" && sale.refunds.length === 0 && shift != null && sale.shift_id === shift.shiftId;

  return (
    <Dialog open={saleId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3 text-lg">
            <span className="font-mono">{sale?.invoice_no ?? "Sale"}</span>
            {label && <Badge variant={sale?.status === "voided" ? "destructive" : "outline"}>{label}</Badge>}
          </DialogTitle>
          {sale && (
            <DialogDescription>
              {shortDateTime(sale.created_at)} · {sale.cashier}
              {sale.customer_name && ` · ${sale.customer_name}`}
            </DialogDescription>
          )}
        </DialogHeader>

        {error && <ErrorBox>{String(error)}</ErrorBox>}
        {sale && mode === "view" && (
          <SaleView sale={sale} money={money} />
        )}
        {sale && mode === "refund" && (
          <RefundForm sale={sale} money={money} onCancel={() => setMode("view")} onDone={(amount) => done(`Refunded ${money(amount)}.`)} />
        )}
        {sale && mode === "void" && (
          <VoidForm sale={sale} money={money} onCancel={() => setMode("view")} onDone={() => done("Sale voided. The items are back in stock.")} />
        )}

        {sale && mode === "view" && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-4">
            <Button variant="outline" className="h-11 px-4 text-base" onClick={reprint}>
              <Printer /> Reprint
            </Button>
            {canRefund && (
              <Button variant="outline" className="h-11 px-4 text-base" onClick={() => setMode("refund")}>
                <Undo2 /> Refund
              </Button>
            )}
            {canVoid && (
              <Button variant="destructive" className="h-11 px-4 text-base" onClick={() => setMode("void")}>
                <Ban /> Void
              </Button>
            )}
            {notice && (
              <p role="status" className={cn("ml-2 text-sm", notice.tone === "error" ? "text-destructive" : "text-green-700")}>
                {notice.text}
              </p>
            )}
          </div>
        )}
        {sale && mode === "view" && admin && sale.status === "completed" && !canVoid && (
          <p className="text-xs text-muted-foreground">
            {sale.refunds.length > 0
              ? "This sale has refunds, so it can only be refunded further."
              : "Only sales from the open shift can be voided. Use Refund for older sales."}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SaleView({ sale, money }: { sale: SaleDetail; money: (c: number) => string }) {
  const lineDiscounts = sale.items.reduce((s, i) => s + i.line_discount, 0);
  return (
    <div className="space-y-4 text-base">
      <table className="w-full">
        <thead className="text-left text-sm text-muted-foreground">
          <tr>
            <th className="py-1 font-medium">Item</th>
            <th className="py-1 text-right font-medium">Qty</th>
            <th className="py-1 text-right font-medium">Price</th>
            <th className="py-1 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {sale.items.map((i) => (
            <tr key={i.id}>
              <td className="py-1.5">
                {i.product_name}
                {i.refunded_qty > 0 && <span className="ml-2 text-sm text-amber-700">{i.refunded_qty} refunded</span>}
              </td>
              <td className="py-1.5 text-right tabular-nums">{i.qty}</td>
              <td className="py-1.5 text-right tabular-nums">{money(i.unit_price)}</td>
              <td className="py-1.5 text-right tabular-nums">
                {money(i.line_total)}
                {i.line_discount > 0 && <span className="block text-xs text-muted-foreground">−{money(i.line_discount)}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="grid grid-cols-2 gap-6">
        <dl className="space-y-1 text-sm">
          <Row label="Subtotal" value={money(sale.subtotal + lineDiscounts)} />
          {lineDiscounts > 0 && <Row label="Item discounts" value={`−${money(lineDiscounts)}`} />}
          {sale.discount_total > 0 && <Row label="Bill discount" value={`−${money(sale.discount_total)}`} />}
          {sale.tax_total > 0 && <Row label="Tax" value={money(sale.tax_total)} />}
          <Row label="Total" value={money(sale.grand_total)} strong />
        </dl>
        <dl className="space-y-1 text-sm">
          {sale.payments.map((p, i) => (
            <Row key={i} label={`${METHOD_LABEL[p.method] ?? p.method}${p.reference ? ` (${p.reference})` : ""}`} value={money(p.amount)} />
          ))}
          {sale.payments.some((p) => p.change_given > 0) && (
            <Row label="Change" value={money(sale.payments.reduce((s, p) => s + p.change_given, 0))} />
          )}
        </dl>
      </div>

      {sale.status === "voided" && (
        <p className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          Voided {sale.voided_at && shortDateTime(sale.voided_at)}
          {sale.voided_by_name && ` by ${sale.voided_by_name}`}
          {sale.void_reason && `: ${sale.void_reason}`}
        </p>
      )}
      {sale.refunds.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-muted-foreground uppercase">Refunds</h3>
          <ul className="divide-y text-sm">
            {sale.refunds.map((r) => (
              <li key={r.id} className="flex justify-between gap-4 py-1.5">
                <span>
                  {shortDateTime(r.created_at)} · {r.user_name} · {REFUND_LABEL[r.method]}
                  {r.reason && ` · ${r.reason}`}
                </span>
                <span className="tabular-nums">−{money(r.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("flex justify-between", strong && "text-base font-semibold")}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function RefundForm({
  sale,
  money,
  onCancel,
  onDone,
}: {
  sale: SaleDetail;
  money: (c: number) => string;
  onCancel: () => void;
  onDone: (amount: number) => void;
}) {
  const { data: shift } = useCurrentShift();
  const [qty, setQty] = useState<number[]>(() => sale.items.map(() => 0));
  const methods = refundMethods(sale.payments);
  const [method, setMethod] = useState<RefundMethod>(methods[0]);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const { money: saleMoney, lines } = refundInputs(sale);
  const split = splitRefund(saleMoney, lines, qty);
  const left = (i: number) => sale.items[i].qty - sale.items[i].refunded_qty;
  const setAt = (i: number, value: number) => setQty((q) => q.map((v, j) => (j === i ? Math.max(0, Math.min(left(i), value)) : v)));

  async function submit() {
    if (!split.ok) return setError(split.error);
    if (!reason.trim()) return setError("Enter a reason for the refund.");
    setError(null);
    setSaving(true);
    try {
      const result = await refundSale({
        saleId: sale.id,
        items: sale.items.map((item, i) => ({ saleItemId: item.id, qty: qty[i] })).filter((x) => x.qty > 0),
        method,
        reason,
        expectedAmount: split.total,
      });
      onDone(result.amount);
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {!shift && <ErrorBox>Open a shift before giving a refund: the money comes out of the shift.</ErrorBox>}
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Choose how many of each item to refund. They go back into stock.</p>
        <Button variant="outline" className="h-10 px-3 text-sm" onClick={() => setQty(sale.items.map((_, i) => left(i)))}>
          Refund everything
        </Button>
      </div>
      <ul className="divide-y rounded-lg border">
        {sale.items.map((item, i) => (
          <li key={item.id} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{item.product_name}</p>
              <p className="text-sm text-muted-foreground">
                {left(i) === 0 ? "All refunded" : `${left(i)} of ${item.qty} can be refunded`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon-lg" className="size-11" aria-label={`Fewer ${item.product_name}`} disabled={qty[i] === 0} onClick={() => setAt(i, qty[i] - 1)}>
                <Minus />
              </Button>
              <span className="w-8 text-center text-lg tabular-nums">{qty[i]}</span>
              <Button variant="outline" size="icon-lg" className="size-11" aria-label={`More ${item.product_name}`} disabled={qty[i] >= left(i)} onClick={() => setAt(i, qty[i] + 1)}>
                <Plus />
              </Button>
            </div>
            <span className="w-28 text-right tabular-nums">{split.ok ? money(split.amounts[i]) : "—"}</span>
          </li>
        ))}
      </ul>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="mb-1.5 text-sm font-medium">Give the money back as</p>
          <div className={cn("grid gap-2", methods.length === 3 ? "grid-cols-3" : "grid-cols-2")}>
            {methods.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={method === m}
                onClick={() => setMethod(m)}
                className={cn(
                  "h-11 rounded-lg border text-base font-medium",
                  method === m ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
                )}
              >
                {REFUND_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
        <label className="block text-sm font-medium">
          Reason
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} placeholder="e.g. Damaged" className="mt-1.5 h-11 text-base md:text-base" />
        </label>
      </div>

      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex items-center gap-3 border-t pt-4">
        <p className="text-lg">
          Refund: <span className="font-semibold tabular-nums">{split.ok ? money(split.total) : money(0)}</span>
        </p>
        <Button variant="outline" className="ml-auto h-11 px-5 text-base" onClick={onCancel} disabled={saving}>
          Back
        </Button>
        <Button className="h-11 px-5 text-base" onClick={submit} disabled={saving || !split.ok || !shift}>
          {saving ? "Saving…" : "Give refund"}
        </Button>
      </div>
    </div>
  );
}

function VoidForm({
  sale,
  money,
  onCancel,
  onDone,
}: {
  sale: SaleDetail;
  money: (c: number) => string;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (!reason.trim()) return setError("Enter a reason for the void.");
    setSaving(true);
    try {
      await voidSale(sale.id, reason);
      onDone();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  const cash = cashKept(sale.payments);
  return (
    <div className="space-y-4">
      <p>
        Voiding cancels this sale as if it never happened: its items go back into stock and it leaves the shift's totals.
        {cash > 0 && ` Give the customer back ${money(cash)} in cash.`}
      </p>
      <label className="block text-sm font-medium">
        Reason
        <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} placeholder="e.g. Rang up twice" className="mt-1.5 h-11 text-base md:text-base" />
      </label>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex justify-end gap-3 border-t pt-4">
        <Button variant="outline" className="h-11 px-5 text-base" onClick={onCancel} disabled={saving}>
          Back
        </Button>
        <Button variant="destructive" className="h-11 px-5 text-base" onClick={submit} disabled={saving}>
          {saving ? "Voiding…" : "Void sale"}
        </Button>
      </div>
    </div>
  );
}
