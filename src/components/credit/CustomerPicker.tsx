import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorBox, touchInput } from "@/components/FormField";
import { customerFormErrors, getCustomer, listCustomers, saveCustomer, type Customer } from "@/lib/credit";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

/** Finds a customer account, or adds a new one, for a sale on credit. */
export function CustomerPicker({
  selected,
  onSelect,
  currency,
}: {
  selected: Customer | null;
  onSelect: (customer: Customer | null) => void;
  currency: string;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { data: customers = [] } = useQuery({
    queryKey: ["customers", "pick", search],
    queryFn: () => listCustomers(search),
    enabled: !selected && !adding,
    staleTime: 0,
  });

  if (selected) {
    return (
      <div className="flex items-center gap-3 rounded-lg border bg-muted/50 p-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{selected.name}</p>
          <p className="text-sm text-muted-foreground tabular-nums">
            {selected.phone ?? "No phone"} · owes {formatMoney(Math.max(selected.balance, 0), currency)}
          </p>
        </div>
        <Button type="button" variant="outline" className="h-11 px-4 text-base" onClick={() => onSelect(null)}>
          Change
        </Button>
      </div>
    );
  }

  async function add() {
    const errors = customerFormErrors({ name, phone, note: "" });
    const first = errors.name ?? errors.phone;
    if (first) return setError(first);
    setSaving(true);
    setError(null);
    try {
      const id = await saveCustomer({ id: null, name, phone, note: "", isActive: true });
      void queryClient.invalidateQueries({ queryKey: ["customers"] });
      const created = await getCustomer(id);
      if (created) onSelect(created);
      setAdding(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  if (adding) {
    return (
      <div className="space-y-2 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <p className="font-semibold">New customer</p>
          <Button type="button" variant="ghost" size="icon" className="size-10" aria-label="Cancel" onClick={() => setAdding(false)}>
            <X />
          </Button>
        </div>
        <Input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} className={touchInput} autoFocus autoComplete="off" />
        <Input placeholder="Phone (optional)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={touchInput} autoComplete="off" />
        {error && <ErrorBox>{error}</ErrorBox>}
        <Button type="button" className="h-11 w-full text-base" disabled={saving} onClick={add}>
          {saving ? "Saving…" : "Add and choose"}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Customer name or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${touchInput} pl-9`}
            autoComplete="off"
            aria-label="Find customer"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11 px-4 text-base"
          onClick={() => {
            setAdding(true);
            setName(/\d/.test(search) ? "" : search);
            setPhone(/\d/.test(search) ? search : "");
            setError(null);
          }}
        >
          <UserPlus /> New
        </Button>
      </div>
      <ul className="max-h-44 divide-y overflow-y-auto rounded-lg border" aria-label="Customers">
        {customers.length === 0 && <li className="p-3 text-sm text-muted-foreground">No customers found.</li>}
        {customers.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => onSelect(c)}
              className="flex min-h-11 w-full items-center gap-3 px-3 py-1.5 text-left active:bg-muted"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{c.name}</span>
                <span className="block text-xs text-muted-foreground">{c.phone ?? "No phone"}</span>
              </span>
              <span className={cn("text-sm tabular-nums", c.balance > 0 ? "text-amber-700" : "text-muted-foreground")}>
                {c.balance > 0 ? `owes ${formatMoney(c.balance, currency)}` : "nothing owed"}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
