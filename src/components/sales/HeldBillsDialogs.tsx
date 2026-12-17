import { useEffect, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorBox, touchInput } from "@/components/FormField";
import { defaultHoldLabel, type HeldBill } from "@/lib/heldBills";
import { formatMoney } from "@/lib/money";

/** Asks for an optional name, then puts the bill on hold. */
export function HoldDialog({
  open,
  onCancel,
  onHold,
}: {
  open: boolean;
  onCancel: () => void;
  onHold: (label: string) => void;
}) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    if (open) setLabel("");
  }, [open]);

  function submit(e: FormEvent) {
    e.preventDefault();
    onHold(label);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-lg">Hold this bill</DialogTitle>
          <DialogDescription>Serve the next customer and recall this bill later.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <label className="block text-sm font-medium">
            Name <span className="font-normal text-muted-foreground">(optional)</span>
            <Input
              autoFocus
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={defaultHoldLabel()}
              className={`${touchInput} mt-1`}
              autoComplete="off"
              maxLength={60}
            />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-12 px-5 text-base" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" className="h-12 px-5 text-base">
              Hold bill
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Lists held bills to recall or delete. */
export function RecallDialog({
  open,
  bills,
  currency,
  cartHasItems,
  error,
  onCancel,
  onRecall,
  onDelete,
}: {
  open: boolean;
  bills: HeldBill[];
  currency: string;
  cartHasItems: boolean;
  error: string | null;
  onCancel: () => void;
  onRecall: (id: number) => void;
  onDelete: (id: number) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  useEffect(() => {
    if (open) setConfirmDelete(null);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg">Held bills</DialogTitle>
          <DialogDescription>
            {cartHasItems ? "The bill on screen will be held first, so nothing is lost." : "Pick a bill to carry on with it."}
          </DialogDescription>
        </DialogHeader>
        {bills.length === 0 ? (
          <p className="py-6 text-center text-muted-foreground">No bills are on hold.</p>
        ) : (
          <ul className="max-h-[55vh] divide-y overflow-y-auto rounded-lg border">
            {bills.map((b) => (
              <li key={b.id} className="flex items-center gap-2 p-2 pl-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{b.label}</p>
                  <p className="text-sm text-muted-foreground tabular-nums">
                    {b.created_at.slice(11, 16)} · {b.item_count} {b.item_count === 1 ? "item" : "items"} ·{" "}
                    {formatMoney(b.total, currency)}
                  </p>
                </div>
                {confirmDelete === b.id ? (
                  <Button variant="destructive" className="h-12 px-4" onClick={() => onDelete(b.id)}>
                    Delete
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="icon-lg"
                    className="size-12"
                    aria-label={`Delete ${b.label}`}
                    onClick={() => setConfirmDelete(b.id)}
                  >
                    <Trash2 />
                  </Button>
                )}
                <Button className="h-12 px-5 text-base" onClick={() => onRecall(b.id)}>
                  Recall
                </Button>
              </li>
            ))}
          </ul>
        )}
        {error && <ErrorBox>{error}</ErrorBox>}
      </DialogContent>
    </Dialog>
  );
}
