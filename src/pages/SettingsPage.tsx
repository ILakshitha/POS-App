import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Printer, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ErrorBox, FormField, touchInput } from "@/components/FormField";
import { isWindows, useSaveSettings, useSettings } from "@/hooks/useSettings";
import { openCashDrawer, printTestPage } from "@/lib/printing";
import { settingsToForm, validateSettings, type SettingsErrors, type SettingsForm } from "@/lib/settings";
import { cn } from "@/lib/utils";
import BackupSection from "@/components/settings/BackupSection";
import UpdatesSection from "@/components/settings/UpdatesSection";

type Status = { tone: "ok" | "error"; text: string } | null;

export default function SettingsPage() {
  const { data: settings, error: loadError } = useSettings();
  const save = useSaveSettings();
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState<"test" | "drawer" | null>(null);
  const [printerStatus, setPrinterStatus] = useState<Status>(null);

  useEffect(() => {
    if (settings && !form) setForm(settingsToForm(settings));
  }, [settings, form]);

  if (loadError) return <ErrorBox>Could not load settings: {String(loadError)}</ErrorBox>;
  if (!form) return <p className="text-muted-foreground">Loading…</p>;

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) => {
    setForm((f) => (f ? { ...f, [key]: value } : f));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setStatus(null);
  };
  const text = (key: keyof SettingsForm) => (e: { target: { value: string } }) => set(key, e.target.value as never);

  /** Saves the form. Returns false if it is invalid or saving failed. */
  async function saveForm(): Promise<boolean> {
    if (!form) return false;
    const result = validateSettings(form, isWindows);
    if (!result.ok) {
      setErrors(result.errors);
      setStatus({ tone: "error", text: "Fix the highlighted fields." });
      return false;
    }
    setErrors({});
    try {
      await save.mutateAsync(result.values);
      return true;
    } catch (err) {
      setStatus({ tone: "error", text: `Could not save: ${String(err)}` });
      return false;
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await saveForm()) setStatus({ tone: "ok", text: "Settings saved." });
  }

  /** Test print and drawer use the saved settings, so save first. */
  async function tryPrinter(kind: "test" | "drawer") {
    setBusy(kind);
    setStatus(null);
    setPrinterStatus(null);
    try {
      if (!(await saveForm())) {
        setPrinterStatus({ tone: "error", text: "Fix the highlighted fields first." });
        return;
      }
      if (kind === "test") await printTestPage();
      else await openCashDrawer();
      setPrinterStatus({ tone: "ok", text: kind === "test" ? "Test page sent to the printer." : "Drawer signal sent." });
    } catch (err) {
      setPrinterStatus({ tone: "error", text: String(err) });
    } finally {
      setBusy(null);
    }
  }

  const addressHint =
    form.printerType === "network"
      ? "The printer's IP address. Port 9100 is used unless you add one, like 192.168.1.50:9100."
      : isWindows
        ? "The printer's name exactly as it appears in Windows Settings > Printers."
        : "The printer device. Leave empty for /dev/usb/lp0.";

  return (
    <div className="max-w-3xl space-y-6 pb-10">
      <form onSubmit={submit} noValidate className="space-y-6">
        <div className="flex items-center gap-4">
          <h1 className="text-2xl font-semibold">Settings</h1>
          <p
            role="status"
            className={cn("ml-auto text-sm", status?.tone === "error" ? "text-destructive" : "text-green-700")}
          >
            {status?.text}
          </p>
          <Button type="submit" className="h-11 px-6 text-base" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>

        <Section title="Shop" description="Printed at the top and bottom of every receipt.">
          <FormField id="st-name" label="Shop name" error={errors.shopName}>
            <Input id="st-name" value={form.shopName} onChange={text("shopName")} className={touchInput} aria-invalid={errors.shopName ? true : undefined} />
          </FormField>
          <FormField id="st-phone" label="Phone">
            <Input id="st-phone" value={form.shopPhone} onChange={text("shopPhone")} className={touchInput} inputMode="tel" />
          </FormField>
          <FormField id="st-address" label="Address" hint="One line per receipt line" className="col-span-2">
            <Textarea id="st-address" rows={2} value={form.shopAddress} onChange={text("shopAddress")} className="text-base md:text-base" />
          </FormField>
          <FormField id="st-footer" label="Receipt footer" className="col-span-2">
            <Textarea id="st-footer" rows={2} value={form.receiptFooter} onChange={text("receiptFooter")} className="text-base md:text-base" />
          </FormField>
          <FormField id="st-tax" label="Tax rate (%)" hint="Added on top of prices. 0 for no tax." error={errors.taxRate}>
            <Input
              id="st-tax"
              inputMode="decimal"
              value={form.taxRate}
              onChange={text("taxRate")}
              className={`${touchInput} text-right`}
              aria-invalid={errors.taxRate ? true : undefined}
            />
          </FormField>
        </Section>

        <Section title="Receipt printer" description="An 80 mm or 58 mm ESC/POS thermal printer.">
          <fieldset className="col-span-2">
            <legend className="mb-1.5 text-sm font-medium">Connection</legend>
            <div className="grid grid-cols-2 gap-2">
              <Choice active={form.printerType === "usb"} onClick={() => set("printerType", "usb")}>
                USB {isWindows ? "(Windows printer)" : "(device)"}
              </Choice>
              <Choice active={form.printerType === "network"} onClick={() => set("printerType", "network")}>
                Network (LAN)
              </Choice>
            </div>
          </fieldset>
          <FormField
            id="st-address-printer"
            label={form.printerType === "network" ? "IP address" : isWindows ? "Printer name" : "Device path"}
            hint={addressHint}
            error={errors.printerAddress}
            className="col-span-2"
          >
            <Input
              id="st-address-printer"
              value={form.printerAddress}
              onChange={text("printerAddress")}
              placeholder={form.printerType === "network" ? "192.168.1.50" : isWindows ? "EPSON TM-T82 Receipt" : "/dev/usb/lp0"}
              className={touchInput}
              autoComplete="off"
              aria-invalid={errors.printerAddress ? true : undefined}
            />
          </FormField>
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">Paper width</legend>
            <div className="grid grid-cols-2 gap-2">
              <Choice active={form.paperWidth === "80"} onClick={() => set("paperWidth", "80")}>
                80 mm
              </Choice>
              <Choice active={form.paperWidth === "58"} onClick={() => set("paperWidth", "58")}>
                58 mm
              </Choice>
            </div>
          </fieldset>
          <div className="space-y-1">
            <Check checked={form.autoPrint} onChange={(v) => set("autoPrint", v)}>
              Print a receipt after every sale
            </Check>
            <Check checked={form.cashDrawerKick} onChange={(v) => set("cashDrawerKick", v)}>
              Open the cash drawer for cash sales
            </Check>
          </div>
          <div className="col-span-2 flex flex-wrap gap-2 pt-1">
            <Button type="button" variant="outline" className="h-12 px-5 text-base" disabled={busy !== null} onClick={() => tryPrinter("test")}>
              <Printer /> {busy === "test" ? "Printing…" : "Test print"}
            </Button>
            <Button type="button" variant="outline" className="h-12 px-5 text-base" disabled={busy !== null} onClick={() => tryPrinter("drawer")}>
              <Unplug /> {busy === "drawer" ? "Opening…" : "Open drawer"}
            </Button>
            <p className="basis-full text-xs text-muted-foreground">Both save the settings first.</p>
            {printerStatus && <StatusBox status={printerStatus} />}
          </div>
        </Section>
      </form>
      {/* Outside the form: its buttons must not submit the settings. The Settings page is admin only. */}
      <BackupSection />
      <UpdatesSection />
    </div>
  );
}

function StatusBox({ status }: { status: NonNullable<Status> }) {
  return (
    <p
      role="status"
      className={cn(
        "basis-full rounded-lg p-3 text-sm",
        status.tone === "ok" ? "bg-green-50 text-green-800" : "border border-destructive/40 bg-destructive/10 text-destructive",
      )}
    >
      {status.text}
    </p>
  );
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mb-4 text-sm text-muted-foreground">{description}</p>
      <div className="grid grid-cols-2 gap-4">{children}</div>
    </section>
  );
}

function Choice({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn(
        "h-12 rounded-lg border px-3 text-base font-medium",
        active ? "border-primary bg-primary text-primary-foreground" : "active:bg-muted",
      )}
    >
      {children}
    </button>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex min-h-11 items-center gap-3 text-base">
      <input type="checkbox" className="size-5 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}
