import type { ReactNode } from "react";
import { CircleCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { SaleResult } from "@/lib/sales";
import { formatMoney } from "@/lib/money";

/** Shown after a sale is saved: the change to give, then on to the next customer. */
export function SaleCompleteDialog({
  result,
  currency,
  onNewSale,
  extraActions,
}: {
  result: SaleResult | null;
  currency: string;
  onNewSale: () => void;
  extraActions?: ReactNode;
}) {
  return (
    <Dialog open={result !== null} onOpenChange={(open) => !open && onNewSale()}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        {result && (
          <div className="flex flex-col items-center gap-3 text-center">
            <CircleCheck className="size-14 text-green-700" />
            <DialogTitle className="text-xl">Sale complete</DialogTitle>
            <DialogDescription className="text-base">
              {result.invoiceNo} · {formatMoney(result.grandTotal, currency)}
            </DialogDescription>
            <div className="w-full rounded-xl bg-muted py-5">
              <p className="text-base text-muted-foreground">Change</p>
              <p className="text-5xl font-bold tabular-nums">{formatMoney(result.change, currency)}</p>
            </div>
            <div className="grid w-full gap-2">
              {extraActions}
              <Button autoFocus className="h-14 text-lg" onClick={onNewSale}>
                New sale
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
