import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BellRing, Pencil, Printer, Search, UserPlus, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ErrorBox, touchInput } from "@/components/FormField";
import { AccountPaymentDialog } from "@/components/credit/AccountPaymentDialog";
import { CustomerFormDialog } from "@/components/credit/CustomerFormDialog";
import { useCurrency } from "@/hooks/useCatalog";
import { useSaveSettings, useSettings } from "@/hooks/useSettings";
import {
  agingByCustomer,
  creditAging,
  customerLedger,
  ledgerOfDebtors,
  listCustomers,
  parseReminderDays,
  printAccountPayment,
  reminderDue,
  reminderMessage,
  REMINDER_DAY_CHOICES,
  withBalance,
  type Customer,
} from "@/lib/credit";
import { can } from "@/lib/auth";
import { localDate } from "@/lib/reports";
import { formatMoney } from "@/lib/money";
import { useCurrentUser } from "@/stores/authStore";
import { cn } from "@/lib/utils";

const KIND_LABEL = { sale: "Sale on credit", refund: "Refund to account", payment: "Payment" } as const;

export default function CreditPage() {
  const user = useCurrentUser();
  const currency = useCurrency();
  const money = (c: number) => formatMoney(c, currency);
  const { data: settings } = useSettings();
  const saveSettings = useSaveSettings();
  const reminderDays = parseReminderDays(settings?.credit_reminder_days);
  const today = localDate(new Date());

  const [search, setSearch] = useState("");
  const [onlyDue, setOnlyDue] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [editing, setEditing] = useState<Customer | "new" | null>(null);
  const [paying, setPaying] = useState<Customer | null>(null);
  const [reminder, setReminder] = useState<string | null>(null);

  const customers = useQuery({
    queryKey: ["customers", "list", search, showClosed],
    queryFn: () => listCustomers(search, showClosed),
    staleTime: 0,
  });
  const debtors = useQuery({ queryKey: ["customers", "debtors"], queryFn: ledgerOfDebtors, staleTime: 0 });
  const aging = useMemo(() => agingByCustomer(debtors.data ?? [], today), [debtors.data, today]);

  const list = (customers.data ?? []).filter((c) => !onlyDue || reminderDue(aging.get(c.id), reminderDays));
  const selected = customers.data?.find((c) => c.id === selectedId) ?? null;
  const totalOwed = (customers.data ?? []).reduce((t, c) => t + Math.max(c.balance, 0), 0);
  const dueCount = (customers.data ?? []).filter((c) => reminderDue(aging.get(c.id), reminderDays)).length;

  return (
    <div className="flex h-full min-h-0 gap-4">
      {/* Customer list */}
      <section className="flex w-[30rem] shrink-0 flex-col gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold">Credit book</h1>
          <Button className="ml-auto h-11 px-4 text-base" onClick={() => setEditing("new")}>
            <UserPlus /> New customer
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Owed to the shop: <strong className="text-foreground tabular-nums">{money(totalOwed)}</strong>
        </p>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Name or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${touchInput} pl-9`}
            aria-label="Search customers"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Toggle active={onlyDue} onClick={() => setOnlyDue((v) => !v)}>
            <BellRing className="size-4" /> Reminders due ({dueCount})
          </Toggle>
          <Toggle active={showClosed} onClick={() => setShowClosed((v) => !v)}>
            Closed accounts
          </Toggle>
        </div>
        {customers.error && <ErrorBox>Could not load customers: {String(customers.error)}</ErrorBox>}
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto rounded-xl border">
          {list.length === 0 && (
            <li className="p-4 text-sm text-muted-foreground">
              {onlyDue ? "No reminders are due." : search ? "No customers match." : "No customers yet. Add one, or choose Credit when taking payment."}
            </li>
          )}
          {list.map((c) => {
            const due = reminderDue(aging.get(c.id), reminderDays);
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(c.id)}
                  className={cn(
                    "flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left active:bg-muted",
                    selectedId === c.id && "bg-muted",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate font-medium", c.is_active !== 1 && "text-muted-foreground line-through")}>{c.name}</span>
                    <span className="block text-xs text-muted-foreground">{c.phone ?? "No phone"}</span>
                  </span>
                  {due && (
                    <Badge variant="destructive" className="shrink-0">
                      {aging.get(c.id)?.daysOwed} days
                    </Badge>
                  )}
                  <span className={cn("w-28 shrink-0 text-right tabular-nums", c.balance > 0 ? "font-semibold" : "text-muted-foreground")}>
                    {c.balance === 0 ? "—" : money(c.balance)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Remind after</span>
          {REMINDER_DAY_CHOICES.map((d) => (
            <Toggle
              key={d}
              active={reminderDays === d}
              disabled={!can(user, "settings") || saveSettings.isPending}
              onClick={() => saveSettings.mutate({ credit_reminder_days: String(d) })}
            >
              {d} days
            </Toggle>
          ))}
        </div>
      </section>

      {/* Selected customer */}
      <section className="min-w-0 flex-1 overflow-y-auto rounded-xl border p-5">
        {selected ? (
          <CustomerDetail
            customer={selected}
            currency={currency}
            today={today}
            onEdit={() => setEditing(selected)}
            onPay={() => setPaying(selected)}
            onRemind={(since) =>
              setReminder(
                reminderMessage({
                  shopName: settings?.shop_name ?? "",
                  shopPhone: settings?.shop_phone ?? "",
                  customerName: selected.name,
                  balance: selected.balance,
                  since,
                  currency,
                }),
              )
            }
          />
        ) : (
          <p className="flex h-full items-center justify-center text-muted-foreground">Choose a customer to see their account.</p>
        )}
      </section>

      <CustomerFormDialog
        open={editing !== null}
        customer={editing === "new" ? null : editing}
        onOpenChange={(open) => !open && setEditing(null)}
        onSaved={(id) => setSelectedId(id)}
      />
      <AccountPaymentDialog customer={paying} currency={currency} onClose={() => setPaying(null)} />
      <ReminderDialog text={reminder} phone={selected?.phone ?? null} onClose={() => setReminder(null)} />
    </div>
  );
}

function CustomerDetail({
  customer,
  currency,
  today,
  onEdit,
  onPay,
  onRemind,
}: {
  customer: Customer;
  currency: string;
  today: string;
  onEdit: () => void;
  onPay: () => void;
  onRemind: (since: string | null) => void;
}) {
  const money = (c: number) => formatMoney(c, currency);
  const ledger = useQuery({ queryKey: ["ledger", customer.id, customer.balance], queryFn: () => customerLedger(customer.id), staleTime: 0 });
  const rows = withBalance(ledger.data ?? []);
  const aging = creditAging(ledger.data ?? [], today);
  const [printing, setPrinting] = useState<number | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);

  async function reprint(paymentId: number) {
    setPrinting(paymentId);
    setPrintError(null);
    try {
      await printAccountPayment(paymentId, true);
    } catch (err) {
      setPrintError(String(err));
    } finally {
      setPrinting(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-2xl font-semibold">{customer.name}</h2>
          <p className="text-muted-foreground">
            {customer.phone ?? "No phone"}
            {customer.is_active !== 1 && " · account closed"}
          </p>
          {customer.note && <p className="mt-1 text-sm whitespace-pre-line">{customer.note}</p>}
        </div>
        <Button variant="outline" className="h-11 px-4 text-base" onClick={onEdit}>
          <Pencil /> Edit
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted p-4">
        <div className="mr-auto">
          <p className="text-sm text-muted-foreground">{customer.balance < 0 ? "The shop owes them" : "Owes"}</p>
          <p className="text-3xl font-bold tabular-nums">{money(Math.abs(customer.balance))}</p>
          {aging.daysOwed !== null && (
            <p className="text-sm text-muted-foreground">
              Oldest unpaid: {aging.oldestUnpaidAt?.slice(0, 10)} ({aging.daysOwed} days)
            </p>
          )}
        </div>
        {customer.balance > 0 && (
          <>
            <Button variant="outline" className="h-12 px-4 text-base" onClick={() => onRemind(aging.oldestUnpaidAt)}>
              <BellRing /> Reminder
            </Button>
            <Button className="h-12 px-5 text-base" onClick={onPay}>
              <Wallet /> Take payment
            </Button>
          </>
        )}
      </div>

      {printError && <ErrorBox>{printError}</ErrorBox>}
      {ledger.error && <ErrorBox>Could not load the account: {String(ledger.error)}</ErrorBox>}
      {rows.length === 0 ? (
        <p className="text-muted-foreground">Nothing on this account yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>What</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...rows].reverse().map((r) => (
              <TableRow key={`${r.kind}-${r.sale_id ?? r.payment_id}-${r.at}`}>
                <TableCell className="tabular-nums">{r.at.slice(0, 16)}</TableCell>
                <TableCell>
                  {KIND_LABEL[r.kind]}
                  <span className="block text-xs text-muted-foreground">
                    {r.ref}
                    {r.method ? ` · ${r.method}` : ""}
                  </span>
                </TableCell>
                <TableCell className={cn("text-right tabular-nums", r.amount < 0 && "text-green-700")}>
                  {r.amount < 0 ? `-${money(-r.amount)}` : money(r.amount)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{money(r.balance)}</TableCell>
                <TableCell className="w-14 text-right">
                  {r.payment_id !== null && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-11"
                      aria-label="Reprint payment slip"
                      disabled={printing !== null}
                      onClick={() => reprint(r.payment_id as number)}
                    >
                      <Printer />
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function ReminderDialog({ text, phone, onClose }: { text: string | null; phone: string | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog
      open={text !== null}
      onOpenChange={(open) => {
        if (!open) {
          setCopied(false);
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Payment reminder</DialogTitle>
          <DialogDescription>
            Copy this and send it by SMS or WhatsApp{phone ? ` to ${phone}` : ""}.
          </DialogDescription>
        </DialogHeader>
        <Textarea readOnly rows={5} value={text ?? ""} className="text-base md:text-base" onFocus={(e) => e.target.select()} />
        <Button
          className="h-12 text-base"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text ?? "");
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? "Copied" : "Copy message"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function Toggle({
  active,
  onClick,
  children,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex items-center gap-1.5 rounded-full border px-3 font-medium disabled:opacity-60",
        "h-10 text-sm",
        active ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
      )}
    >
      {children}
    </button>
  );
}
