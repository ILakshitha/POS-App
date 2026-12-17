import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorBox, FormField, touchInput } from "@/components/FormField";
import { useAdjustStock } from "@/hooks/useCatalog";
import type { Product } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import { ADJUSTMENT_KINDS, computeStockChange, parseWholeNumber, type AdjustmentKind } from "@/lib/stock";

export function StockAdjustDialog({
  product,
  onOpenChange,
}: {
  product: Product | null;
  onOpenChange: (open: boolean) => void;
}) {
  const adjust = useAdjustStock();
  const [kind, setKind] = useState<AdjustmentKind>("purchase");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!product) return;
    setKind("purchase");
    setQuantity("");
    setNote("");
    setError(null);
  }, [product]);

  if (!product) return null;

  const current = product.stock_qty;
  const parsed = parseWholeNumber(quantity);
  const preview = parsed === null ? null : computeStockChange(kind, parsed, current);
  const hint = ADJUSTMENT_KINDS.find((k) => k.kind === kind)!.hint;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!product) return;
    if (parsed === null) return setError("Enter a whole number of 0 or more.");
    const change = computeStockChange(kind, parsed, current);
    if (!change.ok) return setError(change.error);
    setError(null);
    try {
      await adjust.mutateAsync({ productId: product.id, changeQty: change.changeQty, reason: change.reason, note });
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg">Adjust stock</DialogTitle>
          <DialogDescription>
            {product.name}: <strong className="text-foreground">{current}</strong> in stock now.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} noValidate className="space-y-4">
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">What happened?</legend>
            <div className="grid grid-cols-2 gap-2">
              {ADJUSTMENT_KINDS.map((k) => (
                <button
                  key={k.kind}
                  type="button"
                  aria-pressed={kind === k.kind}
                  onClick={() => {
                    setKind(k.kind);
                    setError(null);
                  }}
                  className={cn(
                    "h-12 rounded-lg border px-3 text-base font-medium transition-colors",
                    kind === k.kind ? "border-primary bg-primary text-primary-foreground" : "bg-background active:bg-muted",
                  )}
                >
                  {k.label}
                </button>
              ))}
            </div>
          </fieldset>

          <FormField id="sa-qty" label={kind === "count" ? "Counted quantity" : "Quantity"} hint={hint}>
            <Input
              id="sa-qty"
              autoFocus
              inputMode="numeric"
              value={quantity}
              onChange={(e) => {
                setQuantity(e.target.value);
                setError(null);
              }}
              className={`${touchInput} text-right tabular-nums`}
              autoComplete="off"
            />
          </FormField>

          <FormField id="sa-note" label="Note (optional)" hint="For example, a supplier invoice number">
            <Textarea id="sa-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="text-base md:text-base" />
          </FormField>

          <p className="rounded-lg bg-muted px-3 py-2 text-base tabular-nums" aria-live="polite">
            {preview?.ok ? (
              <>
                {current} → <strong>{preview.newQty}</strong> ({preview.changeQty > 0 ? "+" : ""}
                {preview.changeQty})
              </>
            ) : (
              <span className="text-muted-foreground">New stock will show here.</span>
            )}
          </p>

          {error && <ErrorBox>{error}</ErrorBox>}

          <DialogFooter>
            <Button type="button" variant="outline" className="h-11 px-5 text-base" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 px-5 text-base" disabled={adjust.isPending}>
              {adjust.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
