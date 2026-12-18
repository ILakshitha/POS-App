import { useEffect, useState, type FormEvent } from "react";
import { Banknote, BookUser, CreditCard, Split } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NumPad } from "@/components/NumPad";
import { ErrorBox, touchInput } from "@/components/FormField";
import { buildPayments, quickCashAmounts, summarisePayments, type Payment, type PaymentMode } from "@/lib/cart";
import { formatAmount, formatMoney, parseMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { CustomerPicker } from "@/components/credit/CustomerPicker";
import type { Customer } from "@/lib/credit";

type Mode = PaymentMode;
type Field = "cash" | "card";

const MODES: { mode: Mode; label: string; icon: typeof Banknote }[] = [
  { mode: "cash", label: "Cash", icon: Banknote },
  { mode: "card", label: "Card", icon: CreditCard },
  { mode: "split", label: "Split", icon: Split },
  { mode: "credit", label: "Credit", icon: BookUser },
];

export function PaymentDialog({
  open,
  total,
  currency,
  saving,
  error,
  onCancel,
  onComplete,
}: {
  open: boolean;
  total: number;
  currency: string;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  /** `customerId` is set for a sale on credit. */
  onComplete: (payments: Payment[], customerId: number | null) => void;
}) {
  const [mode, setMode] = useState<Mode>("cash");
  const [cashText, setCashText] = useState("");
  const [cardText, setCardText] = useState("");
  const [cardRef, setCardRef] = useState("");
  const [field, setField] = useState<Field>("cash");
  const [customer, setCustomer] = useState<Customer | null>(null);

  useEffect(() => {
    if (!open) return;
    setCustomer(null);
    setMode("cash");
    setCashText("");
    setCardText("");
    setCardRef("");
    setField("cash");
  }, [open]);

  const money = (c: number) => formatMoney(c, currency);
  const payments = buildPayments(mode, total, { cash: cashText, card: cardText, reference: cardRef });
  const summary = summarisePayments(total, payments);
  const cardAmount = mode === "split" ? Math.max(parseMoney(cardText) ?? 0, 0) : 0;
  const cashDue = Math.max(total - cardAmount, 0);
  const badCash = cashText !== "" && (parseMoney(cashText) ?? -1) < 0;
  const badCard = mode === "split" && cardText !== "" && (parseMoney(cardText) ?? -1) < 0;
  const isCredit = mode === "credit";
  const onAccount = payments.filter((p) => p.method === "credit").reduce((t, p) => t + p.amount, 0);
  const canComplete = summary.canComplete && !badCash && !badCard && !saving && (!isCredit || customer !== null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (canComplete) onComplete(payments, isCredit ? (customer?.id ?? null) : null);
  }

  const numpadValue = field === "card" ? cardText : cashText;
  const setNumpadValue = field === "card" ? setCardText : setCashText;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onCancel()}>
      <DialogContent className="sm:max-w-3xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle className="text-xl">Payment</DialogTitle>
          <DialogDescription className="text-base">
            Total to pay <strong className="text-2xl text-foreground tabular-nums">{money(total)}</strong>
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="grid grid-cols-2 gap-5">
          <div className="space-y-4">
            <div role="radiogroup" aria-label="Payment method" className="grid grid-cols-4 gap-2">
              {MODES.map(({ mode: m, label, icon: Icon }) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => {
                    setMode(m);
                    setField(m === "card" ? "card" : "cash");
                  }}
                  className={cn(
                    "flex h-16 flex-col items-center justify-center gap-1 rounded-lg border text-base font-medium",
                    mode === m ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
                  )}
                >
                  <Icon className="size-5" /> {label}
                </button>
              ))}
            </div>

            {isCredit && <CustomerPicker selected={customer} onSelect={setCustomer} currency={currency} />}

            {(mode === "card" || mode === "split") && (
              <div className="space-y-2">
                {mode === "split" && (
                  <AmountField
                    label="Card amount"
                    value={cardText}
                    onChange={setCardText}
                    active={field === "card"}
                    onFocus={() => setField("card")}
                    invalid={badCard}
                  />
                )}
                <label className="block text-sm font-medium">
                  Card slip reference <span className="font-normal text-muted-foreground">(optional)</span>
                  <Input
                    value={cardRef}
                    onChange={(e) => setCardRef(e.target.value)}
                    className={`${touchInput} mt-1`}
                    autoFocus={mode === "card"}
                    autoComplete="off"
                    placeholder="e.g. last 4 digits or approval code"
                  />
                </label>
              </div>
            )}

            {mode !== "card" && (
              <div className="space-y-2">
                <AmountField
                  label={isCredit ? "Paid now in cash (optional)" : "Cash received"}
                  value={cashText}
                  onChange={setCashText}
                  active={field === "cash"}
                  onFocus={() => setField("cash")}
                  invalid={badCash}
                  autoFocus={!isCredit}
                />
                <div className={cn("grid grid-cols-4 gap-2", isCredit && "hidden")}>
                  {quickCashAmounts(cashDue).map((amount) => (
                    <button
                      key={amount}
                      type="button"
                      onClick={() => {
                        setCashText(formatAmount(amount).replace(/,/g, ""));
                        setField("cash");
                      }}
                      className="h-12 rounded-lg border bg-secondary text-sm font-medium tabular-nums active:bg-muted"
                    >
                      {amount === cashDue ? "Exact" : formatAmount(amount).replace(/\.00$/, "")}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <dl className="space-y-1 rounded-lg bg-muted p-3 text-lg tabular-nums">
              <div className="flex justify-between">
                <dt>{isCredit ? "Paid now" : "Paid"}</dt>
                <dd>{money(summary.paid - onAccount)}</dd>
              </div>
              {isCredit ? (
                <div className="flex justify-between text-2xl font-bold">
                  <dt>On account</dt>
                  <dd>{money(onAccount)}</dd>
                </div>
              ) : summary.remaining > 0 ? (
                <div className="flex justify-between font-semibold text-destructive">
                  <dt>Still to pay</dt>
                  <dd>{money(summary.remaining)}</dd>
                </div>
              ) : (
                <div className="flex justify-between text-2xl font-bold">
                  <dt>Change</dt>
                  <dd>{money(summary.change)}</dd>
                </div>
              )}
            </dl>
            {summary.error && <ErrorBox>{summary.error}</ErrorBox>}
            {isCredit && !customer && <p className="text-sm text-muted-foreground">Choose the customer whose account this goes on.</p>}
          </div>

          <div className="flex flex-col gap-3">
            {mode !== "card" ? (
              <NumPad value={numpadValue} onChange={setNumpadValue} />
            ) : (
              <p className="flex flex-1 items-center justify-center rounded-lg border border-dashed p-6 text-center text-muted-foreground">
                Charge {money(total)} on the card machine, then press Complete sale.
              </p>
            )}
            {error && <ErrorBox>{error}</ErrorBox>}
            <div className="mt-auto grid grid-cols-[auto_1fr] gap-2">
              <Button type="button" variant="outline" className="h-16 px-5 text-base" disabled={saving} onClick={onCancel}>
                Back
              </Button>
              <Button type="submit" className="h-16 text-xl font-bold" disabled={!canComplete}>
                {saving ? "Saving…" : "Complete sale"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AmountField({
  label,
  value,
  onChange,
  active,
  onFocus,
  invalid,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  active: boolean;
  onFocus: () => void;
  invalid: boolean;
  autoFocus?: boolean;
}) {
  return (
    <label className="block text-sm font-medium">
      {label}
      <Input
        inputMode="decimal"
        placeholder="0.00"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        className={cn("mt-1 h-14 text-right text-2xl tabular-nums md:text-2xl", active && "ring-3 ring-ring/50")}
      />
    </label>
  );
}
