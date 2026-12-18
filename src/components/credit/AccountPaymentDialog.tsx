import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Banknote, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NumPad } from "@/components/NumPad";
import { ErrorBox, touchInput } from "@/components/FormField";
import { checkAccountPayment, printAccountPayment, receiveAccountPayment, type Customer } from "@/lib/credit";
import { formatAmount, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

type Done = { balance: number; printError: string | null };

/** Takes a payment on a customer's account and prints the slip. */
export function AccountPaymentDialog({
  customer,
  currency,
  onClose,
}: {
  customer: Customer | null;
  currency: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [method, setMethod] = useState<"cash" | "card">("cash");
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [printSlip, setPrintSlip] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    if (!customer) return;
    setMethod("cash");
    setText("");
    setNote("");
    setError(null);
    setDone(null);
  }, [customer]);

  if (!customer) return null;
  const money = (c: number) => formatMoney(c, currency);
  const check = checkAccountPayment(text, customer.balance, currency);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!customer || check.amount === null) return;
    setSaving(true);
    setError(null);
    try {
      const result = await receiveAccountPayment({ customerId: customer.id, method, amount: check.amount, note });
      void queryClient.invalidateQueries({ queryKey: ["customers"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger"] });
      let printError: string | null = null;
      if (printSlip) {
        try {
          await printAccountPayment(result.paymentId);
        } catch (err) {
          printError = String(err);
        }
      }
      setDone({ balance: result.balance, printError });
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-2xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle className="text-xl">Payment from {customer.name}</DialogTitle>
          <DialogDescription className="text-base">
            {done ? "Thank you." : <>Owes <strong className="text-foreground tabular-nums">{money(customer.balance)}</strong></>}
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="space-y-4">
            <p className="rounded-lg bg-green-50 p-4 text-lg text-green-800">
              Payment saved. {done.balance > 0 ? `Still owes ${money(done.balance)}.` : "The account is paid up."}
            </p>
            {done.printError && <ErrorBox>The slip did not print: {done.printError}</ErrorBox>}
            <Button type="button" className="h-12 w-full text-base" onClick={onClose}>
              Done
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="grid grid-cols-2 gap-5">
            <div className="space-y-3">
              <div role="radiogroup" aria-label="Paid by" className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["cash", "Cash", Banknote],
                    ["card", "Card", CreditCard],
                  ] as const
                ).map(([m, label, Icon]) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={method === m}
                    onClick={() => setMethod(m)}
                    className={cn(
                      "flex h-14 items-center justify-center gap-2 rounded-lg border text-base font-medium",
                      method === m ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
                    )}
                  >
                    <Icon className="size-5" /> {label}
                  </button>
                ))}
              </div>
              <label className="block text-sm font-medium">
                Amount paid
                <Input
                  inputMode="decimal"
                  placeholder="0.00"
                  value={text}
                  autoFocus
                  onChange={(e) => setText(e.target.value)}
                  aria-invalid={check.error ? true : undefined}
                  autoComplete="off"
                  className="mt-1 h-14 text-right text-2xl tabular-nums md:text-2xl"
                />
              </label>
              <Button
                type="button"
                variant="secondary"
                className="h-11 w-full text-base"
                onClick={() => setText(formatAmount(customer.balance).replace(/,/g, ""))}
              >
                All of it: {money(customer.balance)}
              </Button>
              <label className="block text-sm font-medium">
                Note <span className="font-normal text-muted-foreground">(optional)</span>
                <Input value={note} onChange={(e) => setNote(e.target.value)} className={`${touchInput} mt-1`} autoComplete="off" />
              </label>
              <label className="flex min-h-11 items-center gap-3 text-base">
                <input type="checkbox" className="size-5 accent-primary" checked={printSlip} onChange={(e) => setPrintSlip(e.target.checked)} />
                Print a slip for the customer
              </label>
              {check.error && <ErrorBox>{check.error}</ErrorBox>}
              {error && <ErrorBox>{error}</ErrorBox>}
            </div>
            <div className="flex flex-col gap-3">
              <NumPad value={text} onChange={setText} />
              <div className="mt-auto grid grid-cols-[auto_1fr] gap-2">
                <Button type="button" variant="outline" className="h-14 px-5 text-base" disabled={saving} onClick={onClose}>
                  Back
                </Button>
                <Button type="submit" className="h-14 text-lg font-bold" disabled={saving || check.amount === null}>
                  {saving ? "Saving…" : "Take payment"}
                </Button>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
