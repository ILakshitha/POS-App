import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NumPad } from "@/components/NumPad";
import { touchInput } from "@/components/FormField";
import { parseDiscount } from "@/lib/cart";
import { formatAmount, formatMoney } from "@/lib/money";

export type DiscountTarget = { title: string; base: number; current: number; apply: (cents: number) => void };

/** Enter a discount as an amount ("50") or a percentage ("10%"). */
export function DiscountDialog({
  target,
  currency,
  onClose,
}: {
  target: DiscountTarget | null;
  currency: string;
  onClose: () => void;
}) {
  const [text, setText] = useState("");

  useEffect(() => {
    if (target) setText(target.current > 0 ? formatAmount(target.current).replace(/,/g, "") : "");
  }, [target]);

  if (!target) return null;
  const cents = parseDiscount(text, target.base);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (cents === null || !target) return;
    target.apply(cents);
    onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-lg">{target.title}</DialogTitle>
          <DialogDescription>
            Out of {formatMoney(target.base, currency)}. Type an amount, or a percentage like 10%.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <Input
            aria-label="Discount"
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={`${touchInput} text-right text-xl tabular-nums md:text-xl`}
            aria-invalid={cents === null ? true : undefined}
          />
          <p className="text-right text-base tabular-nums" aria-live="polite">
            {cents === null ? (
              <span className="text-destructive">Not a valid discount</span>
            ) : (
              <>
                Discount <strong>{formatMoney(cents, currency)}</strong>
              </>
            )}
          </p>
          <NumPad value={text} onChange={setText} allowPercent />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="h-12 px-5 text-base"
              onClick={() => {
                target.apply(0);
                onClose();
              }}
            >
              No discount
            </Button>
            <Button type="submit" className="h-12 px-5 text-base" disabled={cents === null}>
              Apply
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
