import type { ReactNode } from "react";
import { Minus, Percent, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cartTotals, lineGross, lineTotal, type CartLine } from "@/lib/cart";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { useCartStore } from "@/stores/cartStore";
import type { DiscountTarget } from "./DiscountDialog";

/** The bill on the right of the Sales page: lines, totals and the Pay button. */
export function CartPanel({
  currency,
  taxRateBp,
  onDiscount,
  onPay,
  actions,
  headerAction,
}: {
  currency: string;
  taxRateBp: number;
  onDiscount: (target: DiscountTarget) => void;
  onPay: () => void;
  actions: ReactNode;
  headerAction?: ReactNode;
}) {
  const { cart, setQty, remove, setLineDiscount, setBillDiscount } = useCartStore();
  const totals = cartTotals(cart, taxRateBp);
  const money = (c: number) => formatMoney(c, currency);

  return (
    <section aria-label="Bill" className="flex min-h-0 flex-col rounded-xl border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <h2 className="text-lg font-semibold">Bill</h2>
        <span className="flex items-center gap-3 text-sm text-muted-foreground">
          {totals.itemCount} {totals.itemCount === 1 ? "item" : "items"}
          {headerAction}
        </span>
      </div>

      <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
        {cart.lines.length === 0 && (
          <li className="p-6 text-center text-muted-foreground">Scan a barcode or tap a product to start.</li>
        )}
        {cart.lines.map((line) => (
          <CartLineRow
            key={line.productId}
            line={line}
            money={money}
            onQty={(qty) => setQty(line.productId, qty)}
            onRemove={() => remove(line.productId)}
            onDiscount={() =>
              onDiscount({
                title: `Discount on ${line.name}`,
                base: lineGross(line),
                current: line.lineDiscount,
                apply: (cents) => setLineDiscount(line.productId, cents),
              })
            }
          />
        ))}
      </ul>

      <dl className="space-y-1 border-t px-4 py-3 text-base tabular-nums">
        <Row label="Subtotal" value={money(totals.grossTotal)} />
        {totals.lineDiscountTotal > 0 && (
          <Row label="Item discounts" value={`−${money(totals.lineDiscountTotal)}`} muted />
        )}
        <div className="flex items-center justify-between">
          <dt>
            <button
              type="button"
              className="flex h-9 items-center gap-1 rounded-md px-2 -ml-2 text-primary underline-offset-4 active:bg-muted disabled:text-muted-foreground"
              disabled={cart.lines.length === 0}
              onClick={() =>
                onDiscount({
                  title: "Bill discount",
                  base: totals.subtotal,
                  current: totals.billDiscount,
                  apply: setBillDiscount,
                })
              }
            >
              <Percent className="size-4" /> Bill discount
            </button>
          </dt>
          <dd>{totals.billDiscount > 0 ? `−${money(totals.billDiscount)}` : "—"}</dd>
        </div>
        {taxRateBp > 0 && <Row label={`Tax (${taxRateBp / 100}%)`} value={money(totals.taxTotal)} />}
        <div className="flex items-baseline justify-between pt-1 text-2xl font-bold">
          <dt>Total</dt>
          <dd>{money(totals.grandTotal)}</dd>
        </div>
      </dl>

      <div className="space-y-2 border-t p-3">
        <div className="grid grid-cols-3 gap-2">{actions}</div>
        <Button className="h-16 w-full text-xl font-bold" disabled={cart.lines.length === 0} onClick={onPay}>
          Pay {money(totals.grandTotal)}
          <kbd className="ml-2 rounded border border-primary-foreground/30 px-1.5 text-xs font-normal opacity-70">F12</kbd>
        </Button>
      </div>
    </section>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={cn("flex justify-between", muted && "text-muted-foreground")}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function CartLineRow({
  line,
  money,
  onQty,
  onRemove,
  onDiscount,
}: {
  line: CartLine;
  money: (cents: number) => string;
  onQty: (qty: number) => void;
  onRemove: () => void;
  onDiscount: () => void;
}) {
  const short = line.qty > line.stockQty;
  return (
    <li className="px-3 py-2">
      <div className="flex justify-between gap-2">
        <span className="font-medium leading-snug">{line.name}</span>
        <span className="font-semibold tabular-nums">{money(lineTotal(line))}</span>
      </div>
      <div className="mt-0.5 flex justify-between text-sm text-muted-foreground tabular-nums">
        <span>
          {money(line.unitPrice)} × {line.qty}
        </span>
        {line.lineDiscount > 0 && <span>−{money(line.lineDiscount)}</span>}
      </div>
      {short && (
        <p className="text-xs text-amber-700">
          Only {Math.max(line.stockQty, 0)} in stock. You can still sell it.
        </p>
      )}
      <div className="mt-1.5 flex items-center gap-1.5">
        <Button variant="outline" size="icon-lg" className="size-11" aria-label={`One less ${line.name}`} onClick={() => onQty(line.qty - 1)}>
          <Minus />
        </Button>
        <span className="w-10 text-center text-lg font-semibold tabular-nums" aria-label="Quantity">
          {line.qty}
        </span>
        <Button variant="outline" size="icon-lg" className="size-11" aria-label={`One more ${line.name}`} onClick={() => onQty(line.qty + 1)}>
          <Plus />
        </Button>
        <Button
          variant={line.lineDiscount > 0 ? "secondary" : "outline"}
          className="ml-auto h-11 px-3"
          aria-label={`Discount on ${line.name}`}
          onClick={onDiscount}
        >
          <Percent /> Disc.
        </Button>
        <Button variant="destructive" size="icon-lg" className="size-11" aria-label={`Remove ${line.name}`} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
    </li>
  );
}
