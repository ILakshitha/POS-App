import { useState, type FormEvent } from "react";
import { Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorBox, FormField, touchInput } from "@/components/FormField";
import { PinPad } from "@/components/PinPad";
import { newPinError, pinError, setupAdmin, type SessionUser } from "@/lib/auth";

type Step = "name" | "pin" | "confirm";

/** First run: create the admin who owns the shop's data. */
export default function SetupPage({ onDone }: { onDone: (user: SessionUser) => void }) {
  const [step, setStep] = useState<Step>("name");
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function submitName(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("Enter your name.");
    setError(null);
    setStep("pin");
  }

  function submitPin() {
    const err = pinError(pin);
    if (err) return setError(err);
    setError(null);
    setStep("confirm");
  }

  async function submitConfirm() {
    const err = newPinError(pin, confirm);
    if (err) {
      setError(err);
      setConfirm("");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      onDone(await setupAdmin(name.trim(), pin));
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  function back() {
    setError(null);
    if (step === "confirm") {
      setConfirm("");
      setStep("pin");
    } else {
      setPin("");
      setStep("name");
    }
  }

  return (
    <div className="flex h-screen items-center justify-center bg-muted/40 p-6">
      <div className="w-full max-w-md rounded-2xl border bg-background p-8 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <Store className="size-8" />
          <div>
            <h1 className="text-2xl font-semibold">Welcome</h1>
            <p className="text-sm text-muted-foreground">Set up the admin account to start.</p>
          </div>
        </div>

        {step === "name" && (
          <form onSubmit={submitName} className="space-y-5">
            <FormField id="setup-name" label="Your name" hint="Shown on receipts and reports.">
              <Input
                id="setup-name"
                autoFocus
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={touchInput}
              />
            </FormField>
            {error && <ErrorBox>{error}</ErrorBox>}
            <Button type="submit" className="h-12 w-full text-base">
              Next
            </Button>
          </form>
        )}

        {step !== "name" && (
          <div className="space-y-5">
            <p className="text-center text-base font-medium">
              {step === "pin" ? "Choose a PIN of 4 to 8 digits" : "Enter the same PIN again"}
            </p>
            <PinPad
              key={step}
              value={step === "pin" ? pin : confirm}
              onChange={step === "pin" ? setPin : setConfirm}
              onEnter={step === "pin" ? submitPin : submitConfirm}
              disabled={saving}
            />
            {error && <ErrorBox>{error}</ErrorBox>}
            <div className="grid grid-cols-2 gap-3">
              <Button variant="outline" className="h-12 text-base" onClick={back} disabled={saving}>
                Back
              </Button>
              <Button className="h-12 text-base" onClick={step === "pin" ? submitPin : submitConfirm} disabled={saving}>
                {step === "pin" ? "Next" : saving ? "Saving…" : "Finish"}
              </Button>
            </div>
            <p className="text-center text-xs text-muted-foreground">
              Keep this PIN safe. The admin can add cashiers and change prices.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
