import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorBox, FormField, touchInput } from "@/components/FormField";
import { customerFormErrors, saveCustomer, type Customer, type CustomerFormErrors } from "@/lib/credit";

/** Adds a customer (`customer` null) or edits one. Calls `onSaved` with the id. */
export function CustomerFormDialog({
  open,
  customer,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  customer: Customer | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [active, setActive] = useState(true);
  const [errors, setErrors] = useState<CustomerFormErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(customer?.name ?? "");
    setPhone(customer?.phone ?? "");
    setNote(customer?.note ?? "");
    setActive(customer ? customer.is_active === 1 : true);
    setErrors({});
    setSaveError(null);
  }, [open, customer]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found = customerFormErrors({ name, phone, note });
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      const id = await saveCustomer({ id: customer?.id ?? null, name, phone, note, isActive: active });
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
      onSaved(id);
      onOpenChange(false);
    } catch (err) {
      setSaveError(String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg">{customer ? "Edit customer" : "New customer"}</DialogTitle>
          <DialogDescription>A phone number lets you send payment reminders.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          <FormField id="cf-name" label="Name" error={errors.name}>
            <Input id="cf-name" value={name} onChange={(e) => setName(e.target.value)} className={touchInput} autoFocus autoComplete="off" aria-invalid={errors.name ? true : undefined} />
          </FormField>
          <FormField id="cf-phone" label="Phone" hint="Optional" error={errors.phone}>
            <Input id="cf-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={touchInput} autoComplete="off" aria-invalid={errors.phone ? true : undefined} />
          </FormField>
          <FormField id="cf-note" label="Note" hint="Optional, e.g. address or credit limit agreed">
            <Textarea id="cf-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="text-base md:text-base" />
          </FormField>
          {customer && (
            <label className="flex min-h-11 items-center gap-3 text-base">
              <input type="checkbox" className="size-5 accent-primary" checked={active} onChange={(e) => setActive(e.target.checked)} />
              <span>
                Account open
                <span className="block text-xs text-muted-foreground">An account can be closed once nothing is owed.</span>
              </span>
            </label>
          )}
          {saveError && <ErrorBox>{saveError}</ErrorBox>}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11 px-5 text-base" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 px-5 text-base" disabled={saving}>
              {saving ? "Saving…" : customer ? "Save" : "Add customer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
